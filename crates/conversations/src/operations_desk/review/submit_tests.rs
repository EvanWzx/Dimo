//! Tests for the Review Studio submit pipeline: state transitions, round
//! conflicts, attachment validation and placement, payload rendering, delivery
//! retry semantics, legacy conversation delivery, and artifact compatibility.

use std::{
    path::Path,
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicUsize, Ordering},
    },
};

use api_types::{
    ReviewAnnotation, ReviewAnnotationAnchor, ReviewAnnotationAnchorKind, ReviewAnnotationState,
    ReviewArtifactAnchor, ReviewAttachmentKind, ReviewBaseLabel, ReviewDecision,
    ReviewImageRegionAnchor, ReviewImageRegionMutation, ReviewNormRect, ReviewPixelRect,
    ReviewShape, ReviewSide, ReviewSubmitAttachmentInput, ReviewTargetKind, ReviewTextRangeAnchor,
    ReworkMode, WorkItemArtifactApprovalState, WorkItemArtifactSourceKind, WorkItemStatus,
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use sqlx::SqlitePool;
use uuid::Uuid;

use super::{
    ConversationDeliveryRequest, GroupSpaceDeliveryRequest, ReviewCommitFence, ReviewDeliverySink,
    ReviewGitBaseResolver, ReviewGitFileDiff, ReviewRuntimeDeps,
    annotations::CreateReviewAnnotationRequest,
    limits::{MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_COUNT, decode_and_validate_png_attachments},
    payload::{RenderedAttachmentPaths, ReviewPayloadInput, render_rework_payload_markdown},
    submit::{ReviewSubmitStorageDirs, SubmitReviewRequest, submit_review_at},
};
use crate::{
    collaboration::test_support::{create_session, setup_pool},
    operations_desk::{
        AddWorkItemArtifactRequest, CreateWorkItemRequest, CreateWorkRequest, OperationsDeskError,
        OperationsDeskService, ReviewArtifactRequest, TransitionWorkItemRequest,
    },
};

struct FakeResolver {
    diffs: Vec<ReviewGitFileDiff>,
}

#[async_trait::async_trait]
impl ReviewGitBaseResolver for FakeResolver {
    async fn list_worktree_diffs(
        &self,
        _workspace_id: Uuid,
        _workspace_root: &Path,
    ) -> Result<Vec<ReviewGitFileDiff>, OperationsDeskError> {
        Ok(self.diffs.clone())
    }
}

struct PausedResolver {
    entered: tokio::sync::Notify,
    resume: tokio::sync::Notify,
}

#[async_trait::async_trait]
impl ReviewGitBaseResolver for PausedResolver {
    async fn list_worktree_diffs(
        &self,
        _workspace_id: Uuid,
        _workspace_root: &Path,
    ) -> Result<Vec<ReviewGitFileDiff>, OperationsDeskError> {
        self.entered.notify_one();
        self.resume.notified().await;
        Ok(Vec::new())
    }
}

struct FakeFence;

#[async_trait::async_trait]
impl ReviewCommitFence for FakeFence {
    async fn wait_visible(&self) -> Result<(), OperationsDeskError> {
        Ok(())
    }
}

struct FakeDelivery {
    group_calls: Mutex<Vec<GroupSpaceDeliveryRequest>>,
    conversation_calls: Mutex<Vec<ConversationDeliveryRequest>>,
    fail_group_remaining: AtomicUsize,
    fail_conversation: bool,
}

impl FakeDelivery {
    fn new(fail_group_remaining: usize) -> Self {
        Self {
            group_calls: Mutex::new(Vec::new()),
            conversation_calls: Mutex::new(Vec::new()),
            fail_group_remaining: AtomicUsize::new(fail_group_remaining),
            fail_conversation: false,
        }
    }

    fn group_calls(&self) -> MutexGuard<'_, Vec<GroupSpaceDeliveryRequest>> {
        self.group_calls.lock().expect("group calls lock")
    }

    fn conversation_calls(&self) -> MutexGuard<'_, Vec<ConversationDeliveryRequest>> {
        self.conversation_calls
            .lock()
            .expect("conversation calls lock")
    }
}

#[async_trait::async_trait]
impl ReviewDeliverySink for FakeDelivery {
    async fn deliver_to_group_space(
        &self,
        req: GroupSpaceDeliveryRequest,
    ) -> Result<String, OperationsDeskError> {
        self.group_calls().push(req);
        if self.fail_group_remaining.load(Ordering::SeqCst) > 0 {
            self.fail_group_remaining.fetch_sub(1, Ordering::SeqCst);
            return Err(OperationsDeskError::internal(
                "simulated group delivery failure",
            ));
        }
        Ok("group-message-1".to_string())
    }

    async fn deliver_to_conversation(
        &self,
        req: ConversationDeliveryRequest,
    ) -> Result<(), OperationsDeskError> {
        self.conversation_calls().push(req);
        if self.fail_conversation {
            return Err(OperationsDeskError::internal(
                "simulated conversation delivery failure",
            ));
        }
        Ok(())
    }
}

struct Fakes {
    resolver: FakeResolver,
    fence: FakeFence,
    delivery: FakeDelivery,
}

impl Fakes {
    fn new(diffs: Vec<ReviewGitFileDiff>, fail_group_remaining: usize) -> Self {
        Self {
            resolver: FakeResolver { diffs },
            fence: FakeFence,
            delivery: FakeDelivery::new(fail_group_remaining),
        }
    }

    fn deps(&self) -> ReviewRuntimeDeps<'_> {
        ReviewRuntimeDeps {
            git_base: &self.resolver,
            commit_fence: &self.fence,
            delivery: &self.delivery,
        }
    }
}

struct TestStorage {
    snapshots: tempfile::TempDir,
    legacy: tempfile::TempDir,
    collection: tempfile::TempDir,
}

impl TestStorage {
    fn new() -> Self {
        Self {
            snapshots: tempfile::tempdir().expect("snapshots tempdir"),
            legacy: tempfile::tempdir().expect("legacy attachments tempdir"),
            collection: tempfile::tempdir().expect("collection tempdir"),
        }
    }

    fn dirs(&self) -> ReviewSubmitStorageDirs {
        ReviewSubmitStorageDirs {
            snapshots_dir: self.snapshots.path().to_path_buf(),
            legacy_attachments_dir: self.legacy.path().to_path_buf(),
            space_collection_dir_override: Some(self.collection.path().to_path_buf()),
        }
    }
}

fn diff(file_path: &str, base: Option<&str>) -> ReviewGitFileDiff {
    ReviewGitFileDiff {
        file_path: file_path.to_string(),
        base_bytes: base.map(|text| text.as_bytes().to_vec()),
        head_exists_in_worktree: true,
    }
}

async fn seed_project_workspace(
    pool: &SqlitePool,
    project_id: Uuid,
    workspace_id: Uuid,
    root: &Path,
) {
    sqlx::query("INSERT INTO projects (id, name) VALUES (?, ?)")
        .bind(project_id)
        .bind("submit-test-project")
        .execute(pool)
        .await
        .expect("insert project");
    sqlx::query(
        "INSERT INTO workspaces (id, project_id, task_id, branch, container_ref, use_worktree)
         VALUES (?, ?, ?, 'main', ?, 1)",
    )
    .bind(workspace_id)
    .bind(project_id)
    .bind(Uuid::new_v4())
    .bind(root.to_string_lossy().to_string())
    .execute(pool)
    .await
    .expect("insert workspace");
}

async fn seed_member(pool: &SqlitePool, member_id: &str, project_id: &str) {
    sqlx::query(
        "INSERT INTO collaboration_members (
            id, name, role_id, agent, model, project_id, department, write_access, created_at
         ) VALUES (?, ?, 'researcher', 'codex', NULL, ?, 'research', 'write_isolated', '2026-12-09T00:00:00Z')",
    )
    .bind(member_id)
    .bind(member_id)
    .bind(project_id)
    .execute(pool)
    .await
    .expect("insert member");
}

async fn seed_assignment(
    pool: &SqlitePool,
    work_item_id: &str,
    member_id: &str,
    workspace_id: Uuid,
) {
    sqlx::query(
        "INSERT INTO work_item_assignments (
            id, work_item_id, member_id, workspace_id, override_skills_json, override_mcps_json,
            write_access, claim_state, created_at, updated_at
         ) VALUES (?, ?, ?, ?, '[]', '[]', 'write_isolated', 'claimed', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z')",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(work_item_id)
    .bind(member_id)
    .bind(workspace_id.to_string())
    .execute(pool)
    .await
    .expect("insert assignment");
}

struct DeskFixture {
    service: OperationsDeskService,
    workspace_root: tempfile::TempDir,
    work_item_id: String,
}

async fn desk_fixture(pool: &SqlitePool, files: &[(&str, &str)]) -> DeskFixture {
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    let workspace_id = Uuid::new_v4();
    let workspace_root = tempfile::tempdir().expect("workspace tempdir");
    for (path, content) in files {
        let full = workspace_root.path().join(path);
        std::fs::create_dir_all(full.parent().expect("parent")).expect("mkdirs");
        std::fs::write(full, content).expect("write workspace file");
    }
    seed_project_workspace(pool, project_uuid, workspace_id, workspace_root.path()).await;
    let project_id = project_uuid.to_string();
    seed_member(pool, "bot-main", &project_id).await;
    let created = service
        .create_work(CreateWorkRequest {
            project_id: project_id.clone(),
            title: "提交审阅测试".to_string(),
            flow_blueprint_ref: None,
        })
        .await
        .expect("create work");
    let work_item_id = created.topology.works[0].bars[0].work_item_id.clone();
    seed_assignment(pool, &work_item_id, "bot-main", workspace_id).await;
    DeskFixture {
        service,
        workspace_root,
        work_item_id,
    }
}

async fn move_to_pending(service: &OperationsDeskService, work_item_id: &str) {
    for status in [WorkItemStatus::Active, WorkItemStatus::PendingApproval] {
        service
            .transition_work_item(TransitionWorkItemRequest {
                work_item_id: work_item_id.to_string(),
                target_status: status,
                approval_note: None,
            })
            .await
            .expect("move work item to pending approval");
    }
}

fn submit_req(work_item_id: &str, decision: ReviewDecision) -> SubmitReviewRequest {
    SubmitReviewRequest {
        work_item_id: work_item_id.to_string(),
        expected_round: 1,
        decision,
        rework_mode: (decision == ReviewDecision::RequestChanges).then_some(ReworkMode::Refine),
        target_kind: (decision == ReviewDecision::RequestChanges).then_some(ReviewTargetKind::Desk),
        target_member_id: None,
        instruction: Some("请按审阅意见修正".to_string()),
        attachments: Vec::new(),
    }
}

fn artifact_anchor() -> ReviewAnnotationAnchor {
    ReviewAnnotationAnchor::Artifact(ReviewArtifactAnchor {
        v: 1,
        file_path: Some("reports/x.md".to_string()),
    })
}

fn annotation_req(work_item_id: &str, body: &str) -> CreateReviewAnnotationRequest {
    CreateReviewAnnotationRequest {
        work_item_id: work_item_id.to_string(),
        artifact_id: None,
        anchor_kind: ReviewAnnotationAnchorKind::Artifact,
        anchor: artifact_anchor(),
        body: body.to_string(),
    }
}

fn image_anchor(file_path: &str, marker_index: u32) -> ReviewAnnotationAnchor {
    ReviewAnnotationAnchor::ImageRegion(ReviewImageRegionAnchor {
        v: 1,
        file_path: file_path.to_string(),
        natural_width: 1280,
        natural_height: 960,
        shape: ReviewShape::Ellipse,
        bbox_px: ReviewPixelRect {
            x: 320,
            y: 180,
            w: 240,
            h: 120,
        },
        bbox_norm: ReviewNormRect {
            x: 0.25,
            y: 0.1875,
            w: 0.1875,
            h: 0.125,
        },
        points_norm: None,
        fragment: "xywh=pixel:320,180,240,120".to_string(),
        marker_index,
        head_sha256: "ab".repeat(32),
        base_label: ReviewBaseLabel::BranchBase,
        extra_regions: Vec::new(),
    })
}

async fn create_image_annotation(
    service: &OperationsDeskService,
    work_item_id: &str,
    body: &str,
) -> ReviewAnnotation {
    service
        .create_review_annotation(CreateReviewAnnotationRequest {
            work_item_id: work_item_id.to_string(),
            artifact_id: None,
            anchor_kind: ReviewAnnotationAnchorKind::ImageRegion,
            anchor: image_anchor("charts/nav.png", 1),
            body: body.to_string(),
        })
        .await
        .expect("create image annotation")
        .annotation
}

fn png_bytes(len: usize) -> Vec<u8> {
    let mut bytes = vec![0u8; len.max(8)];
    bytes[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
    bytes
}

fn png_input(
    annotation_id: Option<String>,
    kind: ReviewAttachmentKind,
    len: usize,
) -> ReviewSubmitAttachmentInput {
    ReviewSubmitAttachmentInput {
        annotation_id,
        kind,
        png_b64: BASE64.encode(png_bytes(len)),
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

async fn submission_count(pool: &SqlitePool, work_item_id: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM review_submissions WHERE work_item_id = ?")
        .bind(work_item_id)
        .fetch_one(pool)
        .await
        .expect("count submissions")
}

#[tokio::test]
async fn approve_transitions_to_completed_and_marks_open_annotations_sent() {
    let pool = setup_pool().await;
    let fixture = desk_fixture(&pool, &[("reports/x.md", "head")]).await;
    assert!(fixture.workspace_root.path().exists());
    move_to_pending(&fixture.service, &fixture.work_item_id).await;
    let annotation = fixture
        .service
        .create_review_annotation(annotation_req(&fixture.work_item_id, "可以批准"))
        .await
        .expect("create annotation")
        .annotation;
    let fakes = Fakes::new(vec![diff("reports/x.md", Some("base"))], 0);
    let storage = TestStorage::new();

    let result = submit_review_at(
        &fixture.service,
        &fakes.deps(),
        SubmitReviewRequest {
            decision: ReviewDecision::Approve,
            rework_mode: None,
            target_kind: None,
            instruction: Some("批准放行".to_string()),
            ..submit_req(&fixture.work_item_id, ReviewDecision::Approve)
        },
        &storage.dirs(),
    )
    .await
    .expect("approve submit");

    assert_eq!(result.work_item.status, WorkItemStatus::Completed);
    assert_eq!(result.submission.decision, ReviewDecision::Approve);
    assert!(result.submission.payload_markdown.is_empty());
    assert!(result.submission.delivered_at.is_none());
    let (state, submission_id): (String, Option<String>) =
        sqlx::query_as("SELECT state, submission_id FROM review_annotations WHERE id = ?")
            .bind(&annotation.id)
            .fetch_one(&pool)
            .await
            .expect("load annotation");
    assert_eq!(state, "sent");
    assert_eq!(
        submission_id.as_deref(),
        Some(result.submission.id.as_str())
    );
    assert_eq!(fakes.delivery.group_calls().len(), 0);
}

#[tokio::test]
async fn request_changes_sends_open_annotations_but_resolved_stays_out_of_payload() {
    let pool = setup_pool().await;
    let fixture = desk_fixture(&pool, &[("reports/x.md", "head")]).await;
    move_to_pending(&fixture.service, &fixture.work_item_id).await;
    let open = fixture
        .service
        .create_review_annotation(annotation_req(&fixture.work_item_id, "开放意见必须发出"))
        .await
        .expect("create open annotation")
        .annotation;
    let resolved = fixture
        .service
        .create_review_annotation(annotation_req(&fixture.work_item_id, "已解决意见不应发出"))
        .await
        .expect("create resolved annotation")
        .annotation;
    fixture
        .service
        .update_review_annotation(super::annotations::UpdateReviewAnnotationRequest {
            annotation_id: resolved.id.clone(),
            body: None,
            state: Some(ReviewAnnotationState::Resolved),
            anchor: None,
        })
        .await
        .expect("resolve annotation");
    let fakes = Fakes::new(vec![diff("reports/x.md", Some("base"))], 0);
    let storage = TestStorage::new();

    let result = submit_review_at(
        &fixture.service,
        &fakes.deps(),
        submit_req(&fixture.work_item_id, ReviewDecision::RequestChanges),
        &storage.dirs(),
    )
    .await
    .expect("request changes submit");

    assert_eq!(result.work_item.status, WorkItemStatus::ChangesRequested);
    assert!(
        result
            .submission
            .payload_markdown
            .contains("开放意见必须发出")
    );
    assert!(
        !result
            .submission
            .payload_markdown
            .contains("已解决意见不应发出")
    );
    assert!(result.submission.delivered_at.is_some());
    assert_eq!(
        result.submission.group_message_id.as_deref(),
        Some("group-message-1")
    );
    assert!(result.submission.delivery_error.is_none());

    let rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT id, state, submission_id FROM review_annotations ORDER BY created_at ASC",
    )
    .fetch_all(&pool)
    .await
    .expect("load annotations");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].0, open.id);
    assert_eq!(rows[0].1, "sent");
    assert_eq!(rows[0].2.as_deref(), Some(result.submission.id.as_str()));
    assert_eq!(rows[1].0, resolved.id);
    assert_eq!(rows[1].1, "resolved");
    assert!(rows[1].2.is_none());

    let calls = fakes.delivery.group_calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].operation_id, result.submission.id);
    assert_eq!(calls[0].target_kind, ReviewTargetKind::Desk);
    assert_eq!(calls[0].target_member_id, None);
}

#[tokio::test]
async fn archive_requires_completed_status_then_archives() {
    let pool = setup_pool().await;
    let fixture = desk_fixture(&pool, &[]).await;
    move_to_pending(&fixture.service, &fixture.work_item_id).await;
    let fakes = Fakes::new(Vec::new(), 0);
    let storage = TestStorage::new();
    let mut req = submit_req(&fixture.work_item_id, ReviewDecision::Archive);
    req.rework_mode = None;
    req.target_kind = None;

    let err = submit_review_at(
        &fixture.service,
        &fakes.deps(),
        req.clone(),
        &storage.dirs(),
    )
    .await
    .expect_err("pending approval item cannot be archived");
    assert_eq!(err.code, "invalid_argument");
    assert_eq!(submission_count(&pool, &fixture.work_item_id).await, 0);

    fixture
        .service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: fixture.work_item_id.clone(),
            target_status: WorkItemStatus::Completed,
            approval_note: None,
        })
        .await
        .expect("complete work item");
    let result = submit_review_at(&fixture.service, &fakes.deps(), req, &storage.dirs())
        .await
        .expect("completed item can be archived");
    assert_eq!(result.work_item.status, WorkItemStatus::Archived);
    assert_eq!(result.submission.decision, ReviewDecision::Archive);
}

#[tokio::test]
async fn expected_round_conflict_writes_no_ledger_or_files() {
    let pool = setup_pool().await;
    let fixture = desk_fixture(&pool, &[("reports/x.md", "head")]).await;
    move_to_pending(&fixture.service, &fixture.work_item_id).await;
    let fakes = Fakes::new(vec![diff("reports/x.md", None)], 0);
    let storage = TestStorage::new();
    let mut req = submit_req(&fixture.work_item_id, ReviewDecision::RequestChanges);
    req.expected_round = 99;

    let err = submit_review_at(&fixture.service, &fakes.deps(), req, &storage.dirs())
        .await
        .expect_err("round mismatch must conflict");
    assert_eq!(err.code, "conflict");
    assert_eq!(submission_count(&pool, &fixture.work_item_id).await, 0);
    let status: String = sqlx::query_scalar("SELECT status FROM work_items WHERE id = ?")
        .bind(&fixture.work_item_id)
        .fetch_one(&pool)
        .await
        .expect("load status");
    assert_eq!(status, WorkItemStatus::PendingApproval.as_str());
    assert_eq!(fakes.delivery.group_calls().len(), 0);
    let snapshot_files = std::fs::read_dir(storage.snapshots.path())
        .expect("read snapshots dir")
        .count();
    assert_eq!(snapshot_files, 0);
}

#[tokio::test]
async fn delivery_failure_is_recorded_and_retry_is_idempotent() {
    let pool = setup_pool().await;
    let fixture = desk_fixture(&pool, &[("reports/x.md", "head")]).await;
    move_to_pending(&fixture.service, &fixture.work_item_id).await;
    let fakes = Fakes::new(vec![diff("reports/x.md", None)], 1);
    let storage = TestStorage::new();

    let result = submit_review_at(
        &fixture.service,
        &fakes.deps(),
        submit_req(&fixture.work_item_id, ReviewDecision::RequestChanges),
        &storage.dirs(),
    )
    .await
    .expect("delivery failure must not roll back the committed ledger");
    assert_eq!(result.work_item.status, WorkItemStatus::ChangesRequested);
    assert!(result.submission.delivered_at.is_none());
    assert!(
        result
            .submission
            .delivery_error
            .as_deref()
            .is_some_and(|error| error.contains("simulated group delivery failure"))
    );
    assert_eq!(submission_count(&pool, &fixture.work_item_id).await, 1);

    let retried = fixture
        .service
        .retry_review_delivery(&fakes.deps(), &result.submission.id)
        .await
        .expect("retry delivery");
    assert!(retried.delivered_at.is_some());
    assert_eq!(retried.group_message_id.as_deref(), Some("group-message-1"));
    assert!(retried.delivery_error.is_none());
    assert_eq!(fakes.delivery.group_calls().len(), 2);
    assert!(
        fakes
            .delivery
            .group_calls()
            .iter()
            .all(|call| call.operation_id == result.submission.id)
    );

    let again = fixture
        .service
        .retry_review_delivery(&fakes.deps(), &result.submission.id)
        .await
        .expect("already delivered retry is a no-op");
    assert!(again.delivered_at.is_some());
    assert_eq!(fakes.delivery.group_calls().len(), 2);
}

#[tokio::test]
async fn legacy_request_changes_materializes_and_delivers_to_conversation_once() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_id = Uuid::new_v4();
    let workspace_id = Uuid::new_v4();
    let session_id = Uuid::new_v4();
    let workspace_root = tempfile::tempdir().expect("workspace tempdir");
    std::fs::write(workspace_root.path().join("report.md"), "legacy head").expect("write file");
    seed_project_workspace(&pool, project_id, workspace_id, workspace_root.path()).await;
    create_session(&pool, session_id, workspace_id, Some("遗留会话")).await;
    sqlx::query("UPDATE sessions SET status = 'inreview' WHERE id = ?")
        .bind(session_id)
        .execute(&pool)
        .await
        .expect("set inreview");
    let virtual_id = format!("legacy-session:{session_id}");
    let fakes = Fakes::new(vec![diff("report.md", Some("legacy base"))], 0);
    let storage = TestStorage::new();
    let mut req = submit_req(&virtual_id, ReviewDecision::RequestChanges);
    req.target_kind = Some(ReviewTargetKind::Conversation);

    let result = submit_review_at(&service, &fakes.deps(), req, &storage.dirs())
        .await
        .expect("legacy submit");
    assert_ne!(result.work_item_id, virtual_id);
    assert_eq!(result.work_item.status, WorkItemStatus::ChangesRequested);
    assert_eq!(
        result.submission.target_kind,
        Some(ReviewTargetKind::Conversation)
    );
    assert_eq!(
        result.submission.target_conversation_id.as_deref(),
        Some(session_id.to_string().as_str())
    );
    assert!(result.submission.delivered_at.is_some());
    assert!(result.submission.group_message_id.is_none());
    assert_eq!(fakes.delivery.group_calls().len(), 0);
    {
        let calls = fakes.delivery.conversation_calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].conversation_id, session_id.to_string());
        assert_eq!(calls[0].operation_id, result.submission.id);
    }
    let work_items: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM work_items")
        .fetch_one(&pool)
        .await
        .expect("count work items");
    assert_eq!(work_items, 1, "legacy submit materializes exactly one row");
}

#[tokio::test]
async fn manual_work_item_without_delivery_target_rejects_request_changes() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_id = Uuid::new_v4();
    sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'manual-project')")
        .bind(project_id)
        .execute(&pool)
        .await
        .expect("insert project");
    let item = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_id.to_string(),
            title: "手工建单".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: Vec::new(),
            auto_activate: true,
        })
        .await
        .expect("create manual item");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("to pending");
    let fakes = Fakes::new(Vec::new(), 0);
    let storage = TestStorage::new();
    let mut req = submit_req(&item.id, ReviewDecision::RequestChanges);
    req.target_kind = Some(ReviewTargetKind::Conversation);

    let err = submit_review_at(&service, &fakes.deps(), req, &storage.dirs())
        .await
        .expect_err("manual item has no valid rework target");
    assert_eq!(err.code, "invalid_argument");
    assert!(err.message.contains("neither desk_stage_id nor"));
    assert_eq!(submission_count(&pool, &item.id).await, 0);
    assert_eq!(fakes.delivery.conversation_calls().len(), 0);
}

#[tokio::test]
async fn image_regions_keep_their_identity_and_independent_note_links() {
    let pool = setup_pool().await;
    let desk = desk_fixture(&pool, &[]).await;
    let service = &desk.service;
    let first = create_image_annotation(service, &desk.work_item_id, "First note").await;
    let second = create_image_annotation(service, &desk.work_item_id, "Second note").await;
    let list = || {
        service.list_review_annotations(super::ListReviewAnnotationsRequest {
            work_item_id: desk.work_item_id.clone(),
            review_round: None,
            state: None,
        })
    };
    let change = |mutation| service.mutate_review_image_region(&desk.work_item_id, mutation);
    let original = list().await.unwrap().image_regions.unwrap();
    let region = &original[0];
    let linked = change(ReviewImageRegionMutation::SetLink {
        region_id: region.id.clone(),
        annotation_id: second.id.clone(),
        linked: true,
    })
    .await
    .unwrap()
    .region
    .unwrap();
    assert_eq!(linked.anchor, region.anchor);
    assert!(linked.annotation_ids.contains(&first.id));
    assert!(linked.annotation_ids.contains(&second.id));
    let projected = list()
        .await
        .unwrap()
        .annotations
        .into_iter()
        .find(|note| note.id == second.id)
        .unwrap();
    let ReviewAnnotationAnchor::ImageRegion(anchor) = projected.anchor else {
        panic!("linked note should project both regions");
    };
    assert_eq!(anchor.extra_regions.len(), 1);

    let geometry = api_types::ReviewImageSubRegion {
        marker_index: None,
        shape: ReviewShape::Rect,
        bbox_px: region.anchor.bbox_px,
        bbox_norm: region.anchor.bbox_norm,
        points_norm: None,
        fragment: region.anchor.fragment.clone(),
    };
    let redrawn = change(ReviewImageRegionMutation::Update {
        region_id: region.id.clone(),
        expected_revision: region.revision,
        geometry: geometry.clone(),
    })
    .await
    .unwrap()
    .region
    .unwrap();
    assert_eq!(redrawn.id, region.id);
    assert_eq!(redrawn.anchor.marker_index, region.anchor.marker_index);
    assert_eq!(redrawn.annotation_ids, linked.annotation_ids);
    assert_eq!(redrawn.anchor.shape, ReviewShape::Rect);
    assert!(
        change(ReviewImageRegionMutation::Update {
            region_id: region.id.clone(),
            expected_revision: region.revision,
            geometry,
        })
        .await
        .is_err()
    );

    let unlinked = change(ReviewImageRegionMutation::SetLink {
        region_id: region.id.clone(),
        annotation_id: second.id.clone(),
        linked: false,
    })
    .await
    .unwrap()
    .region
    .unwrap();
    assert_eq!(unlinked.annotation_ids, vec![first.id.clone()]);
    service.delete_review_annotation(&first.id).await.unwrap();
    let remaining = list().await.unwrap();
    let regions = remaining.image_regions.unwrap();
    assert_eq!(regions[0].id, region.id);
    assert!(regions[0].annotation_ids.is_empty());
    assert_eq!(remaining.annotations[0].body, "Second note");

    change(ReviewImageRegionMutation::Delete {
        region_id: region.id.clone(),
        expected_revision: redrawn.revision,
    })
    .await
    .unwrap();
    assert_eq!(list().await.unwrap().image_regions.unwrap().len(), 1);
}

#[tokio::test]
async fn image_region_binding_waits_for_another_sqlite_writer() {
    use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};

    let dir = tempfile::tempdir().unwrap();
    let options = SqliteConnectOptions::new()
        .filename(dir.path().join("review.sqlite"))
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .foreign_keys(false);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options.clone())
        .await
        .unwrap();
    sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
    // The shared fixture seeds a workspace without a task row.
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&pool)
        .await
        .unwrap();

    let fixture = desk_fixture(&pool, &[]).await;
    let target = create_image_annotation(&fixture.service, &fixture.work_item_id, "Target").await;
    let region_id = target.id.clone();
    let listed = fixture
        .service
        .list_review_annotations(super::ListReviewAnnotationsRequest {
            work_item_id: fixture.work_item_id.clone(),
            review_round: None,
            state: None,
        })
        .await
        .unwrap();
    let region = listed.image_regions.unwrap().pop().unwrap();
    let link = ReviewImageRegionMutation::SetLink {
        region_id: region.id,
        annotation_id: region_id,
        linked: false,
    };

    let other_pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    let writer = other_pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
    let bind = fixture
        .service
        .mutate_review_image_region(&fixture.work_item_id, link);
    tokio::pin!(bind);
    tokio::select! {
        result = &mut bind => panic!("binding completed while another connection held the write lock: {result:?}"),
        _ = tokio::time::sleep(std::time::Duration::from_millis(250)) => {}
    }
    writer.commit().await.unwrap();

    let updated = bind.await.unwrap().region.unwrap();
    assert!(updated.annotation_ids.is_empty());
}

#[tokio::test]
async fn an_annotation_added_during_preparation_prevents_closing_the_round() {
    let pool = setup_pool().await;
    let fixture = desk_fixture(&pool, &[]).await;
    move_to_pending(&fixture.service, &fixture.work_item_id).await;
    let fakes = Fakes::new(Vec::new(), 0);
    let resolver = PausedResolver {
        entered: tokio::sync::Notify::new(),
        resume: tokio::sync::Notify::new(),
    };
    let mut deps = fakes.deps();
    deps.git_base = &resolver;
    let storage = TestStorage::new();
    let mut req = submit_req(&fixture.work_item_id, ReviewDecision::RequestChanges);
    req.target_kind = Some(ReviewTargetKind::Desk);

    let dirs = storage.dirs();
    let (result, annotation) = tokio::join!(
        submit_review_at(&fixture.service, &deps, req, &dirs),
        async {
            resolver.entered.notified().await;
            let annotation =
                create_image_annotation(&fixture.service, &fixture.work_item_id, "late").await;
            resolver.resume.notify_one();
            annotation
        },
    );

    assert_eq!(
        result
            .expect_err("stale annotation payload must conflict")
            .code,
        "conflict"
    );
    let state: String = sqlx::query_scalar("SELECT state FROM review_annotations WHERE id = ?")
        .bind(annotation.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(state, "open");
    assert!(fakes.delivery.group_calls().is_empty());
}

#[tokio::test]
async fn recovery_uses_the_original_group_even_after_the_desk_is_rebound() {
    struct FailedFence;
    #[async_trait::async_trait]
    impl ReviewCommitFence for FailedFence {
        async fn wait_visible(&self) -> Result<(), OperationsDeskError> {
            Err(OperationsDeskError::internal("interrupted after commit"))
        }
    }
    let pool = setup_pool().await;
    let fixture = desk_fixture(&pool, &[]).await;
    move_to_pending(&fixture.service, &fixture.work_item_id).await;
    let fakes = Fakes::new(Vec::new(), 0);
    let mut deps = fakes.deps();
    deps.commit_fence = &FailedFence;
    let storage = TestStorage::new();
    let mut req = submit_req(&fixture.work_item_id, ReviewDecision::RequestChanges);
    req.target_kind = Some(ReviewTargetKind::Desk);
    assert!(
        submit_review_at(&fixture.service, &deps, req, &storage.dirs())
            .await
            .is_err()
    );
    assert!(fakes.delivery.group_calls().is_empty());

    let expected_space: String = sqlx::query_scalar(
        "SELECT target_group_space_id FROM review_submissions WHERE work_item_id = ?",
    )
    .bind(&fixture.work_item_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE desk_stages SET group_space_id = NULL WHERE id = (
            SELECT desk_stage_id FROM work_items WHERE id = ?
        )",
    )
    .bind(&fixture.work_item_id)
    .execute(&pool)
    .await
    .unwrap();

    let recovered = fixture
        .service
        .recover_pending_review_deliveries(&fakes.deps())
        .await
        .unwrap();
    assert_eq!(recovered.len(), 1);
    assert!(recovered[0].delivered_at.is_some());
    assert_eq!(fakes.delivery.group_calls()[0].space_id, expected_space);
    assert!(
        fixture
            .service
            .recover_pending_review_deliveries(&fakes.deps())
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn attachments_and_snapshots_use_space_collection_for_bot_and_app_dir_for_legacy() {
    let pool = setup_pool().await;

    // Bot target: collection-root/review/<work_item>/round-1/.
    let desk = desk_fixture(&pool, &[("charts/nav.png", "png head")]).await;
    move_to_pending(&desk.service, &desk.work_item_id).await;
    let annotation =
        create_image_annotation(&desk.service, &desk.work_item_id, "图形需要调整").await;
    let desk_fakes = Fakes::new(vec![diff("charts/nav.png", Some("png base"))], 0);
    let desk_storage = TestStorage::new();
    let mut desk_req = submit_req(&desk.work_item_id, ReviewDecision::RequestChanges);
    desk_req.target_kind = Some(ReviewTargetKind::Bot);
    desk_req.target_member_id = Some("bot-main".to_string());
    desk_req.attachments = vec![
        png_input(None, ReviewAttachmentKind::Overview, 32),
        png_input(Some(annotation.id.clone()), ReviewAttachmentKind::Crop, 32),
    ];
    let desk_result = submit_review_at(
        &desk.service,
        &desk_fakes.deps(),
        desk_req,
        &desk_storage.dirs(),
    )
    .await
    .expect("bot-targeted submit");
    let desk_dir = desk_storage
        .collection
        .path()
        .join("review")
        .join(&desk.work_item_id)
        .join("round-1")
        .join(&desk_result.submission.id);
    assert!(desk_dir.join("overview.png").exists());
    assert!(desk_dir.join("crop-1.png").exists());
    assert!(
        desk_result
            .submission
            .payload_markdown
            .contains(&desk_dir.display().to_string())
    );
    let desk_sha = sha256_hex(b"png head");
    assert!(desk_storage.snapshots.path().join(&desk_sha).exists());
    let desk_snapshot_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM review_file_snapshots WHERE work_item_id = ? AND review_round = 1",
    )
    .bind(&desk.work_item_id)
    .fetch_one(&pool)
    .await
    .expect("count desk snapshot rows");
    assert_eq!(desk_snapshot_rows, 1);

    // Legacy conversation target: app-data-review-root/<work_item>/round-1/.
    let legacy_service = OperationsDeskService::new(pool.clone());
    let project_id = Uuid::new_v4();
    let workspace_id = Uuid::new_v4();
    let session_id = Uuid::new_v4();
    let legacy_root = tempfile::tempdir().expect("legacy workspace");
    std::fs::create_dir_all(legacy_root.path().join("charts")).expect("mkdir charts");
    std::fs::write(legacy_root.path().join("charts/nav.png"), "legacy png")
        .expect("write legacy png");
    seed_project_workspace(&pool, project_id, workspace_id, legacy_root.path()).await;
    create_session(&pool, session_id, workspace_id, Some("legacy")).await;
    sqlx::query("UPDATE sessions SET status = 'inreview' WHERE id = ?")
        .bind(session_id)
        .execute(&pool)
        .await
        .expect("set inreview");
    let virtual_id = format!("legacy-session:{session_id}");
    let legacy_annotation =
        create_image_annotation(&legacy_service, &virtual_id, "legacy crop").await;
    let legacy_fakes = Fakes::new(vec![diff("charts/nav.png", Some("legacy base"))], 0);
    let legacy_storage = TestStorage::new();
    let mut legacy_req = submit_req(&virtual_id, ReviewDecision::RequestChanges);
    legacy_req.target_kind = Some(ReviewTargetKind::Conversation);
    legacy_req.attachments = vec![
        png_input(None, ReviewAttachmentKind::Overview, 32),
        png_input(
            Some(legacy_annotation.id.clone()),
            ReviewAttachmentKind::Crop,
            32,
        ),
    ];
    let legacy_result = submit_review_at(
        &legacy_service,
        &legacy_fakes.deps(),
        legacy_req,
        &legacy_storage.dirs(),
    )
    .await
    .expect("legacy submit with attachments");
    let legacy_dir = legacy_storage
        .legacy
        .path()
        .join(&legacy_result.work_item_id)
        .join("round-1")
        .join(&legacy_result.submission.id);
    assert!(legacy_dir.join("overview.png").exists());
    assert!(legacy_dir.join("crop-1.png").exists());
    assert!(!legacy_dir.starts_with(legacy_storage.collection.path()));
    let legacy_sha = sha256_hex(b"legacy png");
    assert!(legacy_storage.snapshots.path().join(&legacy_sha).exists());
    let legacy_snapshot_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM review_file_snapshots WHERE work_item_id = ? AND review_round = 1",
    )
    .bind(&legacy_result.work_item_id)
    .fetch_one(&pool)
    .await
    .expect("count legacy snapshot rows");
    assert_eq!(legacy_snapshot_rows, 1);
}

#[tokio::test]
async fn png_magic_per_file_total_and_count_caps_are_enforced() {
    let bad_magic = ReviewSubmitAttachmentInput {
        annotation_id: None,
        kind: ReviewAttachmentKind::Overview,
        png_b64: BASE64.encode(b"not-a-png"),
    };
    let err = decode_and_validate_png_attachments(&[bad_magic]).expect_err("magic rejection");
    assert_eq!(err.code, "invalid_argument");
    assert!(err.message.contains("not a PNG"));

    let too_large = png_input(
        None,
        ReviewAttachmentKind::Overview,
        MAX_ATTACHMENT_BYTES + 1,
    );
    let err = decode_and_validate_png_attachments(&[too_large]).expect_err("per-file cap");
    assert!(err.message.contains("exceeds"));

    let mut total_exceeding = Vec::new();
    let max_png_b64 = BASE64.encode(png_bytes(MAX_ATTACHMENT_BYTES));
    for _ in 0..4 {
        total_exceeding.push(ReviewSubmitAttachmentInput {
            annotation_id: None,
            kind: ReviewAttachmentKind::Overview,
            png_b64: max_png_b64.clone(),
        });
    }
    total_exceeding.push(png_input(None, ReviewAttachmentKind::Crop, 16));
    // The shape validator is intentionally not part of this pure limit test;
    // duplicate overview/crop linkage is validated by submit itself.
    let err = decode_and_validate_png_attachments(&total_exceeding).expect_err("total cap");
    assert!(err.message.contains("in total"));

    let too_many = (0..MAX_ATTACHMENTS_COUNT + 1)
        .map(|_| png_input(None, ReviewAttachmentKind::Overview, 16))
        .collect::<Vec<_>>();
    let err = decode_and_validate_png_attachments(&too_many).expect_err("count cap");
    assert!(err.message.contains("files"));
}

fn payload_annotation(
    id: &str,
    anchor: ReviewAnnotationAnchor,
    body: &str,
    state: ReviewAnnotationState,
) -> ReviewAnnotation {
    let anchor_kind = match &anchor {
        ReviewAnnotationAnchor::Artifact(_) => ReviewAnnotationAnchorKind::Artifact,
        ReviewAnnotationAnchor::TextRange(_) => ReviewAnnotationAnchorKind::TextRange,
        ReviewAnnotationAnchor::ImageRegion(_) => ReviewAnnotationAnchorKind::ImageRegion,
    };
    ReviewAnnotation {
        id: id.to_string(),
        work_item_id: "work-item".to_string(),
        artifact_id: None,
        review_round: 2,
        anchor_kind,
        anchor,
        body: body.to_string(),
        state,
        submission_id: None,
        created_at: "2026-12-09T00:00:00Z".to_string(),
        updated_at: "2026-12-09T00:00:00Z".to_string(),
    }
}

#[test]
fn payload_markdown_matches_contract_template_and_excludes_resolved() {
    let head = format!("ab12cd34{}", "0".repeat(56));
    let text = payload_annotation(
        "ann-text",
        ReviewAnnotationAnchor::TextRange(ReviewTextRangeAnchor {
            v: 1,
            file_path: "reports/x.md".to_string(),
            side: ReviewSide::New,
            start_line: 12,
            end_line: 15,
            quote: "引用原文".to_string(),
            hunk_header: None,
            head_sha256: head,
            base_label: ReviewBaseLabel::LastReview,
        }),
        "意见正文一",
        ReviewAnnotationState::Open,
    );
    let mut ellipse_anchor = image_anchor("charts/nav.png", 2);
    if let ReviewAnnotationAnchor::ImageRegion(image) = &mut ellipse_anchor {
        image.marker_index = 2;
    }
    let ellipse = payload_annotation(
        "ann-ellipse",
        ellipse_anchor,
        "意见正文二",
        ReviewAnnotationState::Open,
    );

    let mut arrow_image = match image_anchor("charts/nav.png", 3) {
        ReviewAnnotationAnchor::ImageRegion(image) => image,
        _ => unreachable!(),
    };
    arrow_image.shape = ReviewShape::Arrow;
    arrow_image.points_norm = Some(vec![[0.10, 0.40], [0.32, 0.52]]);
    let arrow = payload_annotation(
        "ann-arrow",
        ReviewAnnotationAnchor::ImageRegion(arrow_image),
        "意见正文三",
        ReviewAnnotationState::Open,
    );

    let mut freehand_image = match image_anchor("charts/nav.png", 4) {
        ReviewAnnotationAnchor::ImageRegion(image) => image,
        _ => unreachable!(),
    };
    freehand_image.shape = ReviewShape::Freehand;
    freehand_image.points_norm = Some(vec![[0.50, 0.50], [0.52, 0.53]]);
    let freehand = payload_annotation(
        "ann-freehand",
        ReviewAnnotationAnchor::ImageRegion(freehand_image),
        "意见正文四",
        ReviewAnnotationState::Open,
    );
    let resolved = payload_annotation(
        "ann-resolved",
        artifact_anchor(),
        "已解决不应发出",
        ReviewAnnotationState::Resolved,
    );
    let annotations = vec![text, ellipse, arrow, freehand, resolved];
    let mut crop_paths = std::collections::BTreeMap::new();
    crop_paths.insert(
        "ann-ellipse".to_string(),
        "/tmp/review/crop-2.png".to_string(),
    );
    let attachments = RenderedAttachmentPaths {
        overview_path: Some("/tmp/review/overview.png".to_string()),
        crop_paths_by_annotation_id: crop_paths,
    };

    let rendered = render_rework_payload_markdown(&ReviewPayloadInput {
        review_round: 2,
        rework_mode: ReworkMode::Redo,
        instruction: "请优先修复阻塞问题",
        annotations: &annotations,
        attachments: &attachments,
    });
    let expected = concat!(
        "## 老板审阅意见 · 第 2 轮 · 重做\n",
        "请优先修复阻塞问题\n",
        "\n",
        "### 批注（共 4 条）\n",
        "1. `reports/x.md` 第 12–15 行（side=new，对比基线=last_review，head=ab12cd34）\n",
        "   > 引用原文\n",
        "   意见正文一\n",
        "2. `charts/nav.png` 区域 #2（椭圆，对比基线=branch_base）\n",
        "   像素 x=320,y=180,w=240,h=120；归一化 x=0.25,y=0.19,w=0.19,h=0.12；原图 1280×960（已按 EXIF 方向校正）\n",
        "   全图标注：/tmp/review/overview.png\n",
        "   区域裁剪：/tmp/review/crop-2.png\n",
        "   意见正文二\n",
        "3. `charts/nav.png` 区域 #3（箭头）起点 (0.10,0.40)，终点 (0.32,0.52)（归一化）\n",
        "   意见正文三\n",
        "4. `charts/nav.png` 区域 #4（手绘）归一化点列（抽稀后）[(0.50,0.50),(0.52,0.53)]\n",
        "   意见正文四\n",
    );
    assert_eq!(rendered, expected);
}

async fn add_test_artifact(
    service: &OperationsDeskService,
    work_item_id: &str,
    path: &str,
) -> String {
    service
        .add_artifact(AddWorkItemArtifactRequest {
            work_item_id: work_item_id.to_string(),
            desk_stage_id: None,
            source_kind: WorkItemArtifactSourceKind::File,
            title: path.to_string(),
            relative_path: path.to_string(),
            source_member_id: None,
        })
        .await
        .expect("add artifact")
        .artifacts
        .last()
        .expect("artifact present")
        .id
        .clone()
}

#[tokio::test]
async fn artifact_compat_full_changes_and_full_approval_use_submit_ledger() {
    let pool = setup_pool().await;
    let fixture = desk_fixture(&pool, &[]).await;
    move_to_pending(&fixture.service, &fixture.work_item_id).await;
    let artifact_id =
        add_test_artifact(&fixture.service, &fixture.work_item_id, "reports/x.md").await;
    let fakes = Fakes::new(Vec::new(), 0);

    let rejected = fixture
        .service
        .review_artifact_with_deps(
            &fakes.deps(),
            ReviewArtifactRequest {
                artifact_id: artifact_id.clone(),
                decision: WorkItemArtifactApprovalState::ChangesRequested,
                approval_note: Some("请补充压力测试".to_string()),
                transition_work_item: true,
            },
        )
        .await
        .expect("full changes compat submit");
    assert_eq!(
        rejected.artifact.approval_state,
        WorkItemArtifactApprovalState::ChangesRequested
    );
    assert_eq!(rejected.work_item.status, WorkItemStatus::ChangesRequested);
    let (count, target_kind): (i64, String) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(MAX(target_kind), '') FROM review_submissions WHERE work_item_id = ?",
    )
    .bind(&fixture.work_item_id)
    .fetch_one(&pool)
    .await
    .expect("load compat submission");
    assert_eq!(count, 1);
    assert_eq!(target_kind, "desk");
    assert_eq!(fakes.delivery.group_calls().len(), 1);

    fixture
        .service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: fixture.work_item_id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("resubmit to pending");
    let approved = fixture
        .service
        .review_artifact_with_deps(
            &fakes.deps(),
            ReviewArtifactRequest {
                artifact_id,
                decision: WorkItemArtifactApprovalState::Approved,
                approval_note: Some("批准".to_string()),
                transition_work_item: true,
            },
        )
        .await
        .expect("full approval compat submit");
    assert_eq!(
        approved.artifact.approval_state,
        WorkItemArtifactApprovalState::Approved
    );
    assert_eq!(approved.work_item.status, WorkItemStatus::Completed);
    assert_eq!(submission_count(&pool, &fixture.work_item_id).await, 2);
}

#[tokio::test]
async fn artifact_compat_full_changes_without_target_is_rejected_before_update() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_id = Uuid::new_v4();
    sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'manual')")
        .bind(project_id)
        .execute(&pool)
        .await
        .expect("insert project");
    let item = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_id.to_string(),
            title: "手工单".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: Vec::new(),
            auto_activate: true,
        })
        .await
        .expect("create item");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("to pending");
    let artifact_id = add_test_artifact(&service, &item.id, "manual.md").await;
    let fakes = Fakes::new(Vec::new(), 0);

    let err = service
        .review_artifact_with_deps(
            &fakes.deps(),
            ReviewArtifactRequest {
                artifact_id: artifact_id.clone(),
                decision: WorkItemArtifactApprovalState::ChangesRequested,
                approval_note: None,
                transition_work_item: true,
            },
        )
        .await
        .expect_err("manual item full changes must reject");
    assert_eq!(err.code, "invalid_argument");
    assert_eq!(submission_count(&pool, &item.id).await, 0);
    let state: String =
        sqlx::query_scalar("SELECT approval_state FROM work_item_artifacts WHERE id = ?")
            .bind(&artifact_id)
            .fetch_one(&pool)
            .await
            .expect("load artifact state");
    assert_eq!(
        state, "pending",
        "rejected full review must not degrade into a partial write"
    );
}

#[tokio::test]
async fn artifact_compat_partial_approval_updates_only_artifact_without_submission() {
    let pool = setup_pool().await;
    let fixture = desk_fixture(&pool, &[]).await;
    move_to_pending(&fixture.service, &fixture.work_item_id).await;
    let first = add_test_artifact(&fixture.service, &fixture.work_item_id, "one.md").await;
    let _second = add_test_artifact(&fixture.service, &fixture.work_item_id, "two.md").await;
    let fakes = Fakes::new(Vec::new(), 0);

    let result = fixture
        .service
        .review_artifact_with_deps(
            &fakes.deps(),
            ReviewArtifactRequest {
                artifact_id: first.clone(),
                decision: WorkItemArtifactApprovalState::Approved,
                approval_note: Some("先批准第一件".to_string()),
                transition_work_item: true,
            },
        )
        .await
        .expect("partial approval");
    assert_eq!(result.artifact.id, first);
    assert_eq!(
        result.artifact.approval_state,
        WorkItemArtifactApprovalState::Approved
    );
    assert_eq!(result.work_item.status, WorkItemStatus::PendingApproval);
    assert_eq!(
        result.work_item.approval_note.as_deref(),
        Some("先批准第一件")
    );
    assert_eq!(submission_count(&pool, &fixture.work_item_id).await, 0);
    assert_eq!(fakes.delivery.group_calls().len(), 0);

    let partial_changes = fixture
        .service
        .review_artifact_with_deps(
            &fakes.deps(),
            ReviewArtifactRequest {
                artifact_id: first,
                decision: WorkItemArtifactApprovalState::ChangesRequested,
                approval_note: Some("仅本件返工".to_string()),
                transition_work_item: false,
            },
        )
        .await
        .expect("partial changes");
    assert_eq!(
        partial_changes.artifact.approval_state,
        WorkItemArtifactApprovalState::ChangesRequested
    );
    assert_eq!(
        partial_changes.work_item.status,
        WorkItemStatus::PendingApproval
    );
    assert_eq!(submission_count(&pool, &fixture.work_item_id).await, 0);
}
