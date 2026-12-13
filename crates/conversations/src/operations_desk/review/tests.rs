//! Review Studio (`I8`) read/annotation slice tests: baseline resolution tiers,
//! snapshot failure honesty, kind classification, path guarding, annotation CRUD
//! isolation and immutability rules, legacy read/write materialization boundary,
//! and the review-driven inbox regrouping.

use std::path::Path;

use api_types::{
    ReviewAnnotationAnchor, ReviewAnnotationAnchorKind, ReviewAnnotationState,
    ReviewArtifactAnchor, ReviewBaseLabel, ReviewFileKind, ReviewSide, ReviewTextRangeAnchor,
    WorkItemStatus,
};
use sqlx::SqlitePool;
use uuid::Uuid;

use super::{
    ReviewGitBaseResolver, ReviewGitFileDiff,
    annotations::{
        CreateReviewAnnotationRequest, ListReviewAnnotationsRequest, UpdateReviewAnnotationRequest,
    },
    baseline::{
        ReviewFileBlobRequest, capture_round_snapshots_at, classify_review_file_kind,
        load_review_file_blob_at, load_review_files_at,
    },
};
use crate::{
    collaboration::test_support::{create_session, setup_pool},
    operations_desk::{
        AddWorkItemArtifactRequest, CreateWorkItemRequest, OperationsDeskError,
        OperationsDeskService, TransitionWorkItemRequest,
    },
};

/// Fake git baseline resolver returning a fixed diff list.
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

fn diff(file_path: &str, base_bytes: Option<&str>, head_exists: bool) -> ReviewGitFileDiff {
    ReviewGitFileDiff {
        file_path: file_path.to_string(),
        base_bytes: base_bytes.map(|text| text.as_bytes().to_vec()),
        head_exists_in_worktree: head_exists,
    }
}

async fn seed_project_workspace(
    pool: &SqlitePool,
    project_uuid: Uuid,
    workspace_id: Uuid,
    container_ref: &Path,
) {
    sqlx::query("INSERT OR IGNORE INTO projects (id, name) VALUES (?, ?)")
        .bind(project_uuid)
        .bind("Review Project")
        .execute(pool)
        .await
        .expect("insert project");
    sqlx::query(
        "INSERT OR IGNORE INTO workspaces (id, project_id, task_id, branch, container_ref, use_worktree)
         VALUES (?, ?, ?, 'main', ?, 1)",
    )
    .bind(workspace_id)
    .bind(project_uuid)
    .bind(Uuid::new_v4())
    .bind(container_ref.to_string_lossy().to_string())
    .execute(pool)
    .await
    .expect("insert workspace");
}

struct NativeFixture {
    service: OperationsDeskService,
    work_item_id: String,
    workspace_root: tempfile::TempDir,
    snapshots_dir: tempfile::TempDir,
}

/// Seeds one materialized work item whose assignment workspace root is a tempdir.
async fn native_fixture(pool: &SqlitePool, files: &[(&str, &str)]) -> NativeFixture {
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    let workspace_id = Uuid::new_v4();
    let workspace_root = tempfile::tempdir().expect("workspace tempdir");
    let snapshots_dir = tempfile::tempdir().expect("snapshots tempdir");
    for (path, content) in files {
        let full = workspace_root.path().join(path);
        std::fs::create_dir_all(full.parent().expect("parent")).expect("mkdirs");
        std::fs::write(&full, content).expect("write file");
    }
    seed_project_workspace(pool, project_uuid, workspace_id, workspace_root.path()).await;
    let item = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_uuid.to_string(),
            title: "原生审阅单".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: Vec::new(),
            auto_activate: true,
        })
        .await
        .expect("create work item");
    sqlx::query(
        "INSERT INTO work_item_assignments (
            id, work_item_id, member_id, workspace_id, override_skills_json, override_mcps_json,
            write_access, claim_state, created_at, updated_at
         ) VALUES (?, ?, 'bot-x', ?, '[]', '[]', 'write_isolated', 'claimed', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z')",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&item.id)
    .bind(workspace_id.to_string())
    .execute(pool)
    .await
    .expect("seed assignment");
    NativeFixture {
        service,
        work_item_id: item.id,
        workspace_root,
        snapshots_dir,
    }
}

async fn seed_submission(pool: &SqlitePool, work_item_id: &str, round: i64) {
    sqlx::query(
        "INSERT INTO review_submissions (
            id, work_item_id, review_round, decision, rework_mode, target_kind,
            instruction, payload_markdown, created_at
         ) VALUES (?, ?, ?, 'request_changes', 'refine', 'desk', '', '', '2026-12-09T00:00:00Z')",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(work_item_id)
    .bind(round)
    .execute(pool)
    .await
    .expect("seed submission");
}

async fn seed_snapshot_row(
    pool: &SqlitePool,
    work_item_id: &str,
    round: i64,
    file_path: &str,
    sha256: &str,
    byte_size: i64,
) {
    sqlx::query(
        "INSERT INTO review_file_snapshots (
            id, work_item_id, review_round, file_path, content_sha256, byte_size, media_type, captured_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'text/plain', '2026-12-09T00:00:00Z')",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(work_item_id)
    .bind(round)
    .bind(file_path)
    .bind(sha256)
    .bind(byte_size)
    .execute(pool)
    .await
    .expect("seed snapshot row");
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

fn artifact_anchor() -> ReviewAnnotationAnchor {
    ReviewAnnotationAnchor::Artifact(ReviewArtifactAnchor {
        v: 1,
        file_path: None,
    })
}

fn text_anchor(file_path: &str) -> ReviewAnnotationAnchor {
    ReviewAnnotationAnchor::TextRange(ReviewTextRangeAnchor {
        v: 1,
        file_path: file_path.to_string(),
        side: ReviewSide::New,
        start_line: 1,
        end_line: 2,
        quote: "quote".to_string(),
        hunk_header: None,
        head_sha256: "ab".repeat(32),
        base_label: ReviewBaseLabel::BranchBase,
    })
}

fn create_req(work_item_id: &str, body: &str) -> CreateReviewAnnotationRequest {
    CreateReviewAnnotationRequest {
        work_item_id: work_item_id.to_string(),
        artifact_id: None,
        anchor_kind: ReviewAnnotationAnchorKind::Artifact,
        anchor: artifact_anchor(),
        body: body.to_string(),
    }
}

#[tokio::test]
async fn base_resolution_prefers_last_review_then_branch_base_then_empty() {
    let pool = setup_pool().await;
    let fixture = native_fixture(
        &pool,
        &[
            ("src/a.rs", "head-a"),
            ("src/b.rs", "head-b"),
            ("src/c.rs", "head-c"),
        ],
    )
    .await;
    // Round 1 closed: current round becomes 2 and round-1 snapshots become the
    // `last_review` tier for files that have rows.
    seed_submission(&pool, &fixture.work_item_id, 1).await;
    let snap_bytes = b"snapshot-base-a";
    let snap_sha = sha256_hex(snap_bytes);
    std::fs::write(fixture.snapshots_dir.path().join(&snap_sha), snap_bytes)
        .expect("plant snapshot content");
    seed_snapshot_row(&pool, &fixture.work_item_id, 1, "src/a.rs", &snap_sha, 15).await;

    let resolver = FakeResolver {
        diffs: vec![
            diff("src/a.rs", Some("git-base-a"), true),
            diff("src/b.rs", Some("git-base-b"), true),
            diff("src/c.rs", None, true),
        ],
    };
    let response = load_review_files_at(
        &pool,
        &resolver,
        &fixture.work_item_id,
        fixture.snapshots_dir.path(),
    )
    .await
    .expect("load review files");
    assert_eq!(response.current_round, 2);
    assert!(!response.workspace_missing);
    assert_eq!(response.files.len(), 3);

    let file_a = &response.files[0];
    assert_eq!(file_a.file_path, "src/a.rs");
    assert_eq!(file_a.base_label, ReviewBaseLabel::LastReview);
    assert_eq!(file_a.base_text.as_deref(), Some("snapshot-base-a"));
    assert_eq!(file_a.head_text.as_deref(), Some("head-a"));
    assert!(file_a.snapshot_error.is_none());

    let file_b = &response.files[1];
    assert_eq!(file_b.base_label, ReviewBaseLabel::BranchBase);
    assert_eq!(file_b.base_text.as_deref(), Some("git-base-b"));

    let file_c = &response.files[2];
    assert_eq!(file_c.base_label, ReviewBaseLabel::Empty);
    assert_eq!(file_c.base_text, None);
    assert_eq!(file_c.base_byte_size, None);
}

#[tokio::test]
async fn missing_snapshot_content_reports_error_without_downgrade() {
    let pool = setup_pool().await;
    let fixture = native_fixture(&pool, &[("src/a.rs", "head-a")]).await;
    seed_submission(&pool, &fixture.work_item_id, 1).await;
    // Snapshot row exists but the content file was never planted.
    let missing_sha = "0".repeat(64);
    seed_snapshot_row(
        &pool,
        &fixture.work_item_id,
        1,
        "src/a.rs",
        &missing_sha,
        10,
    )
    .await;

    let resolver = FakeResolver {
        diffs: vec![diff("src/a.rs", Some("git-base-a"), true)],
    };
    let response = load_review_files_at(
        &pool,
        &resolver,
        &fixture.work_item_id,
        fixture.snapshots_dir.path(),
    )
    .await
    .expect("load review files");
    let file = &response.files[0];
    assert_eq!(file.base_label, ReviewBaseLabel::LastReview);
    assert!(
        file.snapshot_error
            .as_deref()
            .is_some_and(|error| error.contains("could not be read")),
        "missing snapshot must surface an explicit error, got {:?}",
        file.snapshot_error
    );
    // No silent downgrade to the git branch base.
    assert_eq!(file.base_text, None);
    assert_eq!(file.base_byte_size, None);

    // The lazy blob read for the `old` side fails loudly as well.
    let err = load_review_file_blob_at(
        &pool,
        &resolver,
        ReviewFileBlobRequest {
            work_item_id: fixture.work_item_id.clone(),
            file_path: "src/a.rs".to_string(),
            side: ReviewSide::Old,
        },
        fixture.snapshots_dir.path(),
    )
    .await
    .expect_err("snapshot-backed old side must fail loudly");
    assert_eq!(err.code, "internal");
    assert!(err.message.contains("could not be read"));
}

#[tokio::test]
async fn svg_is_always_classified_as_text() {
    let (kind, media) = classify_review_file_kind("charts/icon.svg", Some(b"<svg></svg>"));
    assert_eq!(kind, ReviewFileKind::Text);
    assert_eq!(media, "image/svg+xml");
    // Even a NUL-bearing sample cannot pull SVG out of the text lane.
    let (kind, _) = classify_review_file_kind("charts/icon.svg", Some(b"\x00\x01\x02"));
    assert_eq!(kind, ReviewFileKind::Text);

    let pool = setup_pool().await;
    let fixture = native_fixture(&pool, &[("charts/icon.svg", "<svg>head</svg>")]).await;
    let resolver = FakeResolver {
        diffs: vec![diff("charts/icon.svg", Some("<svg>base</svg>"), true)],
    };
    let response = load_review_files_at(
        &pool,
        &resolver,
        &fixture.work_item_id,
        fixture.snapshots_dir.path(),
    )
    .await
    .expect("load review files");
    assert_eq!(response.files[0].kind, ReviewFileKind::Text);
    assert_eq!(response.files[0].media_type, "image/svg+xml");
    assert_eq!(
        response.files[0].head_text.as_deref(),
        Some("<svg>head</svg>")
    );
}

#[tokio::test]
async fn oversize_image_degrades_to_metadata_and_blob_is_rejected() {
    let pool = setup_pool().await;
    let service_pool = pool.clone();
    let fixture = native_fixture(&pool, &[]).await;
    // Write a 15 MiB + 1 byte "png" directly into the workspace root.
    let big = vec![0u8; (15 * 1024 * 1024) + 1];
    std::fs::write(fixture.workspace_root.path().join("big.png"), &big).expect("write big png");
    let resolver = FakeResolver {
        diffs: vec![diff("big.png", None, true)],
    };
    let response = load_review_files_at(
        &pool,
        &resolver,
        &fixture.work_item_id,
        fixture.snapshots_dir.path(),
    )
    .await
    .expect("load review files");
    let file = &response.files[0];
    assert_eq!(file.kind, ReviewFileKind::Image);
    assert!(file.too_large, "oversize image must degrade to metadata");
    assert_eq!(file.byte_size, big.len() as u64);
    assert_eq!(file.head_text, None);
    assert_eq!(file.head_sha256, None);

    let err = load_review_file_blob_at(
        &service_pool,
        &resolver,
        ReviewFileBlobRequest {
            work_item_id: fixture.work_item_id.clone(),
            file_path: "big.png".to_string(),
            side: ReviewSide::New,
        },
        fixture.snapshots_dir.path(),
    )
    .await
    .expect_err("oversize blob must be rejected");
    assert_eq!(err.code, "invalid_argument");
}

#[tokio::test]
async fn review_rejects_workspace_bindings_from_other_projects() {
    let pool = setup_pool().await;
    let fixture = native_fixture(&pool, &[("src/a.rs", "same project")]).await;
    let other_project = Uuid::new_v4();
    let other_workspace = Uuid::new_v4();
    let other_root = tempfile::tempdir().unwrap();
    seed_project_workspace(&pool, other_project, other_workspace, other_root.path()).await;
    sqlx::query("UPDATE work_item_assignments SET workspace_id = ? WHERE work_item_id = ?")
        .bind(other_workspace.to_string())
        .bind(&fixture.work_item_id)
        .execute(&pool)
        .await
        .unwrap();

    let result = load_review_files_at(
        &pool,
        &FakeResolver { diffs: vec![] },
        &fixture.work_item_id,
        fixture.snapshots_dir.path(),
    )
    .await;
    assert_eq!(
        result.expect_err("foreign workspace must be rejected").code,
        "invalid_argument"
    );
}

#[tokio::test]
async fn review_omits_protected_paths_on_the_old_side() {
    let pool = setup_pool().await;
    let fixture = native_fixture(&pool, &[]).await;
    let resolver = FakeResolver {
        diffs: vec![diff(".env", Some("synthetic fixture"), false)],
    };
    let files = load_review_files_at(
        &pool,
        &resolver,
        &fixture.work_item_id,
        fixture.snapshots_dir.path(),
    )
    .await
    .unwrap();
    assert!(files.files.is_empty());
    let blob = load_review_file_blob_at(
        &pool,
        &resolver,
        ReviewFileBlobRequest {
            work_item_id: fixture.work_item_id,
            file_path: ".env".to_string(),
            side: ReviewSide::Old,
        },
        fixture.snapshots_dir.path(),
    )
    .await;
    assert_eq!(
        blob.expect_err("protected old-side path is denied").code,
        "invalid_argument"
    );
}

#[tokio::test]
async fn path_escape_and_outside_set_files_are_rejected() {
    let pool = setup_pool().await;
    let fixture = native_fixture(&pool, &[("src/a.rs", "head-a")]).await;
    let resolver = FakeResolver {
        diffs: vec![diff("src/a.rs", Some("base-a"), true)],
    };
    for bad_path in ["../outside.rs", "/etc/passwd", "src/../../outside.rs"] {
        let err = load_review_file_blob_at(
            &pool,
            &resolver,
            ReviewFileBlobRequest {
                work_item_id: fixture.work_item_id.clone(),
                file_path: bad_path.to_string(),
                side: ReviewSide::New,
            },
            fixture.snapshots_dir.path(),
        )
        .await
        .expect_err("path escape must be rejected");
        assert!(
            err.code == "invalid_argument" || err.code == "not_found",
            "unexpected code for {bad_path}: {}",
            err.code
        );
    }
    // A well-formed path that simply is not part of the diff set is rejected too.
    let err = load_review_file_blob_at(
        &pool,
        &resolver,
        ReviewFileBlobRequest {
            work_item_id: fixture.work_item_id.clone(),
            file_path: "src/not-in-diff.rs".to_string(),
            side: ReviewSide::New,
        },
        fixture.snapshots_dir.path(),
    )
    .await
    .expect_err("file outside the review set must be rejected");
    assert_eq!(err.code, "not_found");

    // The happy path still serves content with a sha256.
    let blob = load_review_file_blob_at(
        &pool,
        &resolver,
        ReviewFileBlobRequest {
            work_item_id: fixture.work_item_id.clone(),
            file_path: "src/a.rs".to_string(),
            side: ReviewSide::New,
        },
        fixture.snapshots_dir.path(),
    )
    .await
    .expect("load blob");
    assert_eq!(blob.byte_size, 6);
    assert_eq!(
        blob.content_sha256.as_deref(),
        Some(sha256_hex(b"head-a").as_str())
    );
}

#[tokio::test]
async fn annotation_crud_enforces_project_isolation_and_round_assignment() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let fixture = native_fixture(&pool, &[]).await;
    let other = native_fixture(&pool, &[]).await;

    // Register an artifact on the *other* work item; referencing it here must fail.
    let other_item = service
        .add_artifact(AddWorkItemArtifactRequest {
            work_item_id: other.work_item_id.clone(),
            desk_stage_id: None,
            source_kind: api_types::WorkItemArtifactSourceKind::File,
            title: "别人的交付物".to_string(),
            relative_path: "docs/other.md".to_string(),
            source_member_id: None,
        })
        .await
        .expect("add artifact on other item");
    let foreign_artifact_id = other_item.artifacts[0].id.clone();

    let cross = service
        .create_review_annotation(CreateReviewAnnotationRequest {
            artifact_id: Some(foreign_artifact_id),
            ..create_req(&fixture.work_item_id, "跨单引用")
        })
        .await
        .expect_err("cross-work-item artifact reference must fail");
    assert_eq!(cross.code, "invalid_argument");

    // Variant/kind mismatch is rejected before touching the database.
    let mismatch = service
        .create_review_annotation(CreateReviewAnnotationRequest {
            anchor_kind: ReviewAnnotationAnchorKind::TextRange,
            ..create_req(&fixture.work_item_id, "kind 不匹配")
        })
        .await
        .expect_err("anchor kind mismatch must fail");
    assert_eq!(mismatch.code, "invalid_argument");

    // Happy path: create in round 1, update body/state, list filters, delete.
    let created = fixture
        .service
        .create_review_annotation(create_req(&fixture.work_item_id, "第一处意见"))
        .await
        .expect("create annotation");
    assert_eq!(created.annotation.review_round, 1);
    assert_eq!(created.annotation.state, ReviewAnnotationState::Open);
    assert_eq!(created.work_item_id, fixture.work_item_id);

    let second = fixture
        .service
        .create_review_annotation(CreateReviewAnnotationRequest {
            anchor_kind: ReviewAnnotationAnchorKind::TextRange,
            anchor: text_anchor("src/a.rs"),
            ..create_req(&fixture.work_item_id, "第二处意见")
        })
        .await
        .expect("create text annotation");
    assert_eq!(second.annotation.review_round, 1);

    let updated = fixture
        .service
        .update_review_annotation(UpdateReviewAnnotationRequest {
            annotation_id: created.annotation.id.clone(),
            body: Some("改写后的意见".to_string()),
            state: Some(ReviewAnnotationState::Resolved),
            anchor: None,
        })
        .await
        .expect("update annotation");
    assert_eq!(updated.annotation.body, "改写后的意见");
    assert_eq!(updated.annotation.state, ReviewAnnotationState::Resolved);

    let open_only = fixture
        .service
        .list_review_annotations(ListReviewAnnotationsRequest {
            work_item_id: fixture.work_item_id.clone(),
            review_round: None,
            state: Some(ReviewAnnotationState::Open),
        })
        .await
        .expect("list open annotations");
    assert_eq!(open_only.annotations.len(), 1);
    assert_eq!(open_only.annotations[0].id, second.annotation.id);
    assert_eq!(open_only.current_round, 1);

    let all = fixture
        .service
        .list_review_annotations(ListReviewAnnotationsRequest {
            work_item_id: fixture.work_item_id.clone(),
            review_round: None,
            state: None,
        })
        .await
        .expect("list all annotations");
    assert_eq!(all.annotations.len(), 2);

    let deleted = fixture
        .service
        .delete_review_annotation(&created.annotation.id)
        .await
        .expect("delete annotation");
    assert!(deleted.deleted);
    let remaining = fixture
        .service
        .list_review_annotations(ListReviewAnnotationsRequest {
            work_item_id: fixture.work_item_id.clone(),
            review_round: None,
            state: None,
        })
        .await
        .expect("list after delete");
    assert_eq!(remaining.annotations.len(), 1);
}

#[tokio::test]
async fn sent_annotations_are_read_only() {
    let pool = setup_pool().await;
    let fixture = native_fixture(&pool, &[]).await;
    let created = fixture
        .service
        .create_review_annotation(create_req(&fixture.work_item_id, "已发出"))
        .await
        .expect("create annotation");
    sqlx::query("UPDATE review_annotations SET state = 'sent' WHERE id = ?")
        .bind(&created.annotation.id)
        .execute(&pool)
        .await
        .expect("mark sent");

    let update_err = fixture
        .service
        .update_review_annotation(UpdateReviewAnnotationRequest {
            annotation_id: created.annotation.id.clone(),
            body: Some("改写".to_string()),
            state: None,
            anchor: None,
        })
        .await
        .expect_err("sent annotation must reject update");
    assert_eq!(update_err.code, "conflict");
    let delete_err = fixture
        .service
        .delete_review_annotation(&created.annotation.id)
        .await
        .expect_err("sent annotation must reject delete");
    assert_eq!(delete_err.code, "conflict");

    // 'sent' can never be assigned through the update command either.
    let err = fixture
        .service
        .update_review_annotation(UpdateReviewAnnotationRequest {
            annotation_id: created.annotation.id.clone(),
            body: None,
            state: Some(ReviewAnnotationState::Sent),
            anchor: None,
        })
        .await
        .expect_err("assigning sent directly must fail");
    assert_eq!(err.code, "invalid_argument");
}

#[tokio::test]
async fn closed_round_annotations_are_immutable_even_when_resolved() {
    let pool = setup_pool().await;
    let fixture = native_fixture(&pool, &[]).await;
    let created = fixture
        .service
        .create_review_annotation(create_req(&fixture.work_item_id, "本轮已解决"))
        .await
        .expect("create annotation");
    fixture
        .service
        .update_review_annotation(UpdateReviewAnnotationRequest {
            annotation_id: created.annotation.id.clone(),
            body: None,
            state: Some(ReviewAnnotationState::Resolved),
            anchor: None,
        })
        .await
        .expect("resolve annotation");
    // A submission for round 1 closes the round even though this annotation
    // stayed `resolved` rather than `sent` (plan §7.2 item 3).
    seed_submission(&pool, &fixture.work_item_id, 1).await;

    let update_err = fixture
        .service
        .update_review_annotation(UpdateReviewAnnotationRequest {
            annotation_id: created.annotation.id.clone(),
            body: Some("不应允许".to_string()),
            state: None,
            anchor: None,
        })
        .await
        .expect_err("closed round must reject update");
    assert_eq!(update_err.code, "conflict");
    let delete_err = fixture
        .service
        .delete_review_annotation(&created.annotation.id)
        .await
        .expect_err("closed round must reject delete");
    assert_eq!(delete_err.code, "conflict");

    // New annotations land in the now-current round 2 and stay mutable.
    let round_two = fixture
        .service
        .create_review_annotation(create_req(&fixture.work_item_id, "新一轮"))
        .await
        .expect("create round-2 annotation");
    assert_eq!(round_two.annotation.review_round, 2);
    fixture
        .service
        .update_review_annotation(UpdateReviewAnnotationRequest {
            annotation_id: round_two.annotation.id.clone(),
            body: Some("改写OK".to_string()),
            state: None,
            anchor: None,
        })
        .await
        .expect("round-2 annotation stays mutable");
}

#[tokio::test]
async fn legacy_list_is_read_only_and_never_materializes() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    let workspace_id = Uuid::new_v4();
    let session_id = Uuid::new_v4();
    let workspace_root = tempfile::tempdir().expect("workspace tempdir");
    std::fs::write(workspace_root.path().join("report.md"), "legacy head").expect("write file");
    seed_project_workspace(&pool, project_uuid, workspace_id, workspace_root.path()).await;
    create_session(&pool, session_id, workspace_id, Some("遗留会话")).await;
    sqlx::query("UPDATE sessions SET status = 'inreview' WHERE id = ?")
        .bind(session_id)
        .execute(&pool)
        .await
        .expect("set inreview");

    let virtual_id = format!("legacy-session:{session_id}");
    let list = service
        .list_review_annotations(ListReviewAnnotationsRequest {
            work_item_id: virtual_id.clone(),
            review_round: None,
            state: None,
        })
        .await
        .expect("list annotations of virtual legacy id");
    assert!(list.annotations.is_empty());
    assert_eq!(list.current_round, 1);

    // The read-only file surface works without inserting any work_items row.
    let resolver = FakeResolver {
        diffs: vec![diff("report.md", Some("legacy base"), true)],
    };
    let snapshots_dir = tempfile::tempdir().expect("snapshots tempdir");
    let files = load_review_files_at(&pool, &resolver, &virtual_id, snapshots_dir.path())
        .await
        .expect("load legacy review files");
    assert!(files.is_legacy_projected);
    assert_eq!(files.current_round, 1);
    assert_eq!(files.files.len(), 1);

    let work_item_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM work_items")
        .fetch_one(&pool)
        .await
        .expect("count work items");
    assert_eq!(work_item_rows, 0, "read paths must never materialize");
}

#[tokio::test]
async fn legacy_create_materializes_exactly_once() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    let workspace_id = Uuid::new_v4();
    let session_id = Uuid::new_v4();
    let workspace_root = tempfile::tempdir().expect("workspace tempdir");
    seed_project_workspace(&pool, project_uuid, workspace_id, workspace_root.path()).await;
    create_session(&pool, session_id, workspace_id, Some("遗留会话")).await;
    sqlx::query("UPDATE sessions SET status = 'inreview' WHERE id = ?")
        .bind(session_id)
        .execute(&pool)
        .await
        .expect("set inreview");

    let virtual_id = format!("legacy-session:{session_id}");
    let first = service
        .create_review_annotation(create_req(&virtual_id, "第一条"))
        .await
        .expect("first create materializes");
    assert_ne!(first.work_item_id, virtual_id);
    assert!(
        !first.work_item_id.starts_with("legacy-session:"),
        "response must carry the real work item id"
    );
    assert_eq!(first.project_id, project_uuid.to_string());

    let second = service
        .create_review_annotation(create_req(&virtual_id, "第二条"))
        .await
        .expect("second create reuses the materialized row");
    assert_eq!(second.work_item_id, first.work_item_id);

    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM work_items")
        .fetch_one(&pool)
        .await
        .expect("count work items");
    assert_eq!(rows, 1, "materialization must happen exactly once");

    // The real id now lists both annotations at round 1.
    let list = service
        .list_review_annotations(ListReviewAnnotationsRequest {
            work_item_id: virtual_id.clone(),
            review_round: None,
            state: None,
        })
        .await
        .expect("list after materialization");
    assert_eq!(list.annotations.len(), 2);
    assert_eq!(list.work_item_id, first.work_item_id);
}

#[tokio::test]
async fn capture_round_snapshots_writes_content_addressed_files() {
    let pool = setup_pool().await;
    let fixture = native_fixture(&pool, &[("src/a.rs", "head-a"), ("src/b.rs", "head-b")]).await;
    let resolver = FakeResolver {
        diffs: vec![
            diff("src/a.rs", None, true),
            diff("src/b.rs", None, true),
            diff("src/deleted.rs", Some("gone"), false),
        ],
    };
    let captured = capture_round_snapshots_at(
        &pool,
        &resolver,
        &fixture.work_item_id,
        fixture.snapshots_dir.path(),
    )
    .await
    .expect("capture snapshots");
    assert_eq!(captured.len(), 2, "deleted files are not captured");
    let a = captured
        .iter()
        .find(|entry| entry.file_path == "src/a.rs")
        .expect("captured a");
    assert_eq!(a.content_sha256, sha256_hex(b"head-a"));
    assert_eq!(a.byte_size, 6);
    assert!(
        fixture
            .snapshots_dir
            .path()
            .join(&a.content_sha256)
            .exists(),
        "snapshot content file must exist below the snapshots dir"
    );
    let content = std::fs::read(fixture.snapshots_dir.path().join(&a.content_sha256))
        .expect("read snapshot content");
    assert_eq!(content, b"head-a");
}

#[tokio::test]
async fn inbox_includes_changes_requested_excludes_legacy_done_and_backfills_metrics() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'inbox-proj')")
        .bind(project_uuid)
        .execute(&pool)
        .await
        .expect("insert project");
    let project_id = project_uuid.to_string();

    // One pending item, one changes_requested item, one completed item.
    let pending = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_id.clone(),
            title: "待审".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: Vec::new(),
            auto_activate: true,
        })
        .await
        .expect("create pending item");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: pending.id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("to pending");
    let rework = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_id.clone(),
            title: "已打回".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: Vec::new(),
            auto_activate: true,
        })
        .await
        .expect("create rework item");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: rework.id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("to pending");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: rework.id.clone(),
            target_status: WorkItemStatus::ChangesRequested,
            approval_note: None,
        })
        .await
        .expect("to changes requested");
    let done = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_id.clone(),
            title: "已交付".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: Vec::new(),
            auto_activate: true,
        })
        .await
        .expect("create done item");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: done.id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("to pending");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: done.id.clone(),
            target_status: WorkItemStatus::Completed,
            approval_note: None,
        })
        .await
        .expect("to completed");

    // Two open annotations on the rework item plus one closed round.
    service
        .create_review_annotation(create_req(&rework.id, "意见一"))
        .await
        .expect("annotate rework");
    service
        .create_review_annotation(create_req(&rework.id, "意见二"))
        .await
        .expect("annotate rework again");
    seed_submission(&pool, &done.id, 1).await;

    // A legacy `inreview` session joins pending approval; a legacy `done` session
    // must NOT enter the archive group any more.
    let workspace_id = Uuid::new_v4();
    let legacy_review = Uuid::new_v4();
    let legacy_done = Uuid::new_v4();
    let workspace_root = tempfile::tempdir().expect("workspace tempdir");
    seed_project_workspace(&pool, project_uuid, workspace_id, workspace_root.path()).await;
    create_session(&pool, legacy_review, workspace_id, Some("遗留待审")).await;
    sqlx::query("UPDATE sessions SET status = 'inreview' WHERE id = ?")
        .bind(legacy_review)
        .execute(&pool)
        .await
        .expect("inreview");
    create_session(&pool, legacy_done, workspace_id, Some("遗留已交付")).await;
    sqlx::query("UPDATE sessions SET status = 'done' WHERE id = ?")
        .bind(legacy_done)
        .execute(&pool)
        .await
        .expect("done");

    let inbox = service
        .list_cross_project_inbox(None, true)
        .await
        .expect("load inbox");
    assert_eq!(inbox.pending_approval_count, 2); // pending + legacy inreview
    assert_eq!(inbox.changes_requested_count, 1);
    assert_eq!(inbox.completed_count, 1);
    assert_eq!(inbox.total_count, 4);
    let legacy_done_virtual_id = format!("legacy-session:{legacy_done}");
    assert!(
        !inbox
            .items
            .iter()
            .any(|entry| entry.work_item.id == legacy_done_virtual_id),
        "legacy done sessions must not enter the archive group"
    );

    let rework_entry = inbox
        .items
        .iter()
        .find(|entry| entry.work_item.id == rework.id)
        .expect("rework entry present");
    assert_eq!(rework_entry.open_annotation_count, 2);
    assert_eq!(rework_entry.current_review_round, 1);
    assert_eq!(rework_entry.file_count, Some(0));

    let done_entry = inbox
        .items
        .iter()
        .find(|entry| entry.work_item.id == done.id)
        .expect("done entry present");
    assert_eq!(done_entry.current_review_round, 2);
    assert_eq!(done_entry.open_annotation_count, 0);

    let legacy_entry = inbox
        .items
        .iter()
        .find(|entry| entry.work_item.is_legacy_projected)
        .expect("legacy entry present");
    assert_eq!(legacy_entry.file_count, None);
    assert_eq!(legacy_entry.open_annotation_count, 0);
    assert_eq!(legacy_entry.current_review_round, 1);

    // Group ordering: pending first, rework second, completed last.
    let positions: Vec<WorkItemStatus> = inbox
        .items
        .iter()
        .map(|entry| entry.work_item.status)
        .collect();
    let first_rework = positions
        .iter()
        .position(|status| *status == WorkItemStatus::ChangesRequested)
        .expect("rework present");
    let first_completed = positions
        .iter()
        .position(|status| *status == WorkItemStatus::Completed)
        .expect("completed present");
    assert!(first_rework < first_completed);
    assert!(
        positions
            .iter()
            .take(first_rework)
            .all(|status| *status == WorkItemStatus::PendingApproval)
    );
}

#[tokio::test]
async fn workspace_missing_yields_empty_files_with_targets_intact() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    // Manual work item without any assignment workspace.
    let item = service
        .create_work_item(CreateWorkItemRequest {
            project_id: Uuid::new_v4().to_string(),
            title: "手工建单".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: Vec::new(),
            auto_activate: false,
        })
        .await
        .expect("create manual item");
    let resolver = FakeResolver { diffs: vec![] };
    let snapshots_dir = tempfile::tempdir().expect("snapshots tempdir");
    let files = load_review_files_at(&pool, &resolver, &item.id, snapshots_dir.path())
        .await
        .expect("load files for workspace-less item");
    assert!(files.workspace_missing);
    assert!(files.files.is_empty());
    assert!(files.allowed_target_kinds.is_empty());
}
