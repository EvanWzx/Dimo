//! End-to-end, database-backed tests of the I8 Review Studio delivery chain.
//!
//! Unlike the sibling unit tests (which inject fake `ReviewDeliverySink`s), every
//! test in this file runs against:
//! - a real in-memory SQLite database (`DBService::new_in_memory_for_tests`:
//!   full migrations, shared-cache memory DB, `WritePool(1)` + read-only
//!   `ReadPool(4)` exactly like production);
//! - the REAL production runtime adapters of `operations_desk_review_runtime`:
//!   `ServerReviewGitBaseResolver`, `ServerReviewCommitFence` (bound to the real
//!   write pool) and — most importantly — `ServerReviewDeliverySink`, so group
//!   delivery executes the real `collaboration::post_to_space` pipeline and
//!   conversation delivery executes the real `ConversationInputControl::submit`
//!   durable-input pipeline;
//! - a real `ConversationContext` whose `Deployment` is backed by production
//!   service types (`LocalContainerService`, `EventService`, `ImageService`, …)
//!   sharing the same in-memory database.
//!
//! Explicitly out of scope (and why):
//! - No live agent process is ever launched: the host's launch settings point at
//!   a nonexistent fixture binary, so the post-submit `dispatch_next_queued_input`
//!   kick fails inside the warn-only branch of the production sink. The delivery
//!   contract asserted here is the durable input row, which is exactly what the
//!   production sink treats as the success boundary. This is documented in the
//!   conversation-target test.
//! - Snapshot/git-diff capture is not exercised: fixtures deliberately point the
//!   workspace `container_ref` at a nonexistent path so `capture_round_snapshots`
//!   short-circuits without touching the filesystem. The git resolver itself is
//!   covered by dedicated tests in `operations_desk_review_runtime.rs`. This also
//!   means no test here writes anywhere outside its own tempdirs — the canonical
//!   team-spaces root is never touched because attachments are empty and snapshot
//!   capture never runs.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
};

use agents::{AgentContentBlock, AgentRuntime, SessionLaunchLock, runtime_event_channel};
use api_types::{
    ReviewAnnotationAnchor, ReviewAnnotationAnchorKind, ReviewAnnotationState, ReviewArtifactAnchor,
    ReviewDecision, ReviewTargetKind, ReworkMode, WorkItemStatus,
};
use conversations::{
    AgentRuntimeLaunchSettings, ConversationContext, ConversationHost, ConversationServiceError,
    NoopConversationEventPublisher,
    collaboration::host_add_space_member,
    operations_desk::{
        CreateReviewAnnotationRequest, OperationsDeskService, SubmitReviewRequest,
        TransitionWorkItemRequest, UpdateReviewAnnotationRequest,
    },
};
use db::models::{
    project::{CreateProject, Project},
    repo::Repo,
    session::{CreateSession, Session, SessionStatus},
    task::{CreateTask, Task},
    workspace::{CreateWorkspace, Workspace},
};
use deployment::Deployment;
use git::GitService;
use local_deployment::{container::LocalContainerService, pty::PtyService};
use services::services::{
    config::Config, events::EventService, file_search::FileSearchService,
    filesystem::FilesystemService, image::ImageService, project::ProjectService, repo::RepoService,
};
use sqlx::SqlitePool;
use tokio::sync::{Mutex, RwLock};
use utils::msg_store::MsgStore;
use uuid::Uuid;

use super::operations_desk::execute_operations_desk_domain_command;
use super::operations_desk_review_runtime::ServerReviewRuntime;

// ---------------------------------------------------------------------------
// Test deployment: the production `Deployment` surface backed by production
// service types, all sharing one in-memory `DBService`.
// ---------------------------------------------------------------------------

struct TestDeployment {
    config: Arc<RwLock<Config>>,
    db: db::DBService,
    container: LocalContainerService,
    git: GitService,
    project: ProjectService,
    repo: RepoService,
    image: ImageService,
    filesystem: FilesystemService,
    events: EventService,
    file_search: FileSearchService,
}

impl TestDeployment {
    async fn new(db: db::DBService, settings_dir: &Path) -> Result<Self, String> {
        let config = Arc::new(RwLock::new(Config::default()));
        let git = GitService::new();
        let image = ImageService::new(db.pool.clone()).map_err(|err| err.to_string())?;
        let msg_stores = Arc::new(RwLock::new(HashMap::new()));
        let pty = PtyService::new();
        let container = LocalContainerService::new(
            db.clone(),
            msg_stores,
            config.clone(),
            git.clone(),
            image.clone(),
            settings_dir.join("settings.json"),
            pty,
        )
        .await;
        let events = EventService::new(db.clone(), Arc::new(MsgStore::new()));
        Ok(Self {
            config,
            db,
            container,
            git,
            project: ProjectService::new(),
            repo: RepoService::new(),
            image,
            filesystem: FilesystemService::new(),
            events,
            file_search: FileSearchService::new(),
        })
    }
}

#[async_trait::async_trait]
impl Deployment for TestDeployment {
    fn config(&self) -> &Arc<RwLock<Config>> {
        &self.config
    }

    fn db(&self) -> &db::DBService {
        &self.db
    }

    fn container(&self) -> &dyn services::services::container::ContainerService {
        &self.container
    }

    fn git(&self) -> &GitService {
        &self.git
    }

    fn project(&self) -> &ProjectService {
        &self.project
    }

    fn repo(&self) -> &RepoService {
        &self.repo
    }

    fn image(&self) -> &ImageService {
        &self.image
    }

    fn filesystem(&self) -> &FilesystemService {
        &self.filesystem
    }

    fn events(&self) -> &EventService {
        &self.events
    }

    fn file_search(&self) -> &FileSearchService {
        &self.file_search
    }
}

// ---------------------------------------------------------------------------
// Conversation host: functional for prompt construction, but launch settings
// deliberately point at a nonexistent fixture binary so no agent process ever
// spawns. The dispatch failure lands in the production sink's warn-only branch.
// ---------------------------------------------------------------------------

struct E2eHost;

#[async_trait::async_trait]
impl ConversationHost for E2eHost {
    fn resolve_working_dir(&self, _: &Workspace, container: &str, _: &[Repo]) -> Option<String> {
        Some(container.to_string())
    }

    fn resolve_additional_directories(
        &self,
        _: &Workspace,
        _: &str,
        _: &[Repo],
        _: &str,
    ) -> Vec<PathBuf> {
        Vec::new()
    }

    async fn build_prompt_blocks(
        &self,
        _: &str,
        text: String,
        _: &[String],
        _: &[agents::ConversationFileRef],
    ) -> Result<Vec<AgentContentBlock>, ConversationServiceError> {
        Ok(vec![AgentContentBlock::Text { text }])
    }

    async fn launch_settings(
        &self,
        _: &SqlitePool,
        agent_id: &agents::AgentId,
    ) -> Result<AgentRuntimeLaunchSettings, ConversationServiceError> {
        Ok(AgentRuntimeLaunchSettings {
            auto_approve_mode: agents::AgentAutoApproveMode::Off,
            env: HashMap::new(),
            launch_lock: SessionLaunchLock {
                agent_id: agent_id.clone(),
                absolute_acp_program: std::env::temp_dir().join("dimo-e2e-nonexistent-agent"),
                args: Vec::new(),
                env: Default::default(),
                runtime_version: "fixture".into(),
                acp_version: "fixture".into(),
            },
        })
    }
}

// ---------------------------------------------------------------------------
// Fixture: real in-memory DB + real production runtime adapters + real service.
// ---------------------------------------------------------------------------

struct E2eFixture {
    _settings_dir: tempfile::TempDir,
    service: OperationsDeskService,
    runtime: ServerReviewRuntime,
    writer: SqlitePool,
}

impl E2eFixture {
    async fn new() -> Self {
        let db = db::DBService::new_in_memory_for_tests()
            .await
            .expect("in-memory DBService with full migrations");
        let settings_dir = tempfile::tempdir().expect("settings tempdir");
        let deployment = Arc::new(
            TestDeployment::new(db.clone(), settings_dir.path())
                .await
                .expect("test deployment"),
        );
        let (event_sink, _event_rx) = runtime_event_channel();
        let ctx = ConversationContext {
            deployment,
            agent_runtime: Arc::new(AgentRuntime::new_with_driver(event_sink, false)),
            turn_locks: Arc::new(Mutex::new(HashMap::new())),
            runtime_states: Default::default(),
            row_projectors: Default::default(),
            host: Arc::new(E2eHost),
            event_publisher: Arc::new(NoopConversationEventPublisher),
        };
        let reader = db.reader().as_pool().clone();
        let writer = db.writer().as_pool().clone();
        let runtime = ServerReviewRuntime::new(
            reader.clone(),
            writer.clone(),
            ctx,
            GitService::new(),
            db.writer().clone(),
        );
        let service = OperationsDeskService::with_pools(reader, writer.clone());
        Self {
            _settings_dir: settings_dir,
            service,
            runtime,
            writer,
        }
    }
}

// ---------------------------------------------------------------------------
// Seeding helpers (real model constructors where they exist; direct SQL only
// for operations-desk rows that have no public constructor).
// ---------------------------------------------------------------------------

struct SeededProject {
    project: Project,
    workspace: Workspace,
}

async fn seed_project_workspace(fx: &E2eFixture) -> SeededProject {
    let pool = &fx.writer;
    let project = Project::create(
        pool,
        &CreateProject {
            name: "review-e2e".into(),
            root_path: "/nonexistent/review-e2e-root".into(),
            ..Default::default()
        },
        Uuid::new_v4(),
    )
    .await
    .expect("create project");
    let task = Task::create(
        pool,
        &CreateTask::from_title_description(project.id, "review-e2e-task".into(), None),
        Uuid::new_v4(),
    )
    .await
    .expect("create task");
    // `container_ref` deliberately points at a path that does not exist: the
    // review snapshot capture short-circuits on a missing workspace root, so no
    // test here writes anywhere on disk (see module docs).
    let workspace = Workspace::create(
        pool,
        &CreateWorkspace {
            project_id: project.id,
            parent_workspace_id: None,
            branch: "main".into(),
            container_ref: Some("/nonexistent/review-e2e-workspace".into()),
            use_worktree: true,
            agent_working_dir: None,
        },
        Uuid::new_v4(),
        task.id,
    )
    .await
    .expect("create workspace");
    SeededProject { project, workspace }
}

/// Seeds one desk stage plus one work item in `status`; returns
/// `(work_item_id, stage_key)`.
async fn seed_desk_work_item(
    fx: &E2eFixture,
    project_id: Uuid,
    status: WorkItemStatus,
) -> (String, String) {
    let stage_id = Uuid::new_v4().to_string();
    let stage_key = "analysis".to_string();
    sqlx::query(
        "INSERT INTO desk_stages (id, project_id, stage_key, name, status, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, 'Analysis', 'active', 0, datetime('now', 'subsec'), datetime('now', 'subsec'))",
    )
    .bind(&stage_id)
    .bind(project_id.to_string())
    .bind(&stage_key)
    .execute(&fx.writer)
    .await
    .expect("insert desk stage");
    let work_item_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO work_items (id, project_id, desk_stage_id, title, summary, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'Analysis · review-e2e', '', ?, 'user', datetime('now', 'subsec'), datetime('now', 'subsec'))",
    )
    .bind(&work_item_id)
    .bind(project_id.to_string())
    .bind(&stage_id)
    .bind(status.as_str())
    .execute(&fx.writer)
    .await
    .expect("insert work item");
    (work_item_id, stage_key)
}

/// Creates a real agent session in the workspace (the bot's root conversation).
async fn seed_bot_session(fx: &E2eFixture, workspace_id: Uuid, name: &str) -> Uuid {
    let conversation_id = Uuid::new_v4();
    Session::create(
        &fx.writer,
        &CreateSession {
            executor: Some("codex".into()),
            agent_id: Some(api_types::AgentId::parse("codex").expect("valid agent id")),
            provider_instance_id: None,
            task_id: None,
            name: Some(name.into()),
            initial_prompt: None,
            status: Some(SessionStatus::InProgress),
        },
        conversation_id,
        workspace_id,
    )
    .await
    .expect("create bot session");
    conversation_id
}

/// Ensures the stage group space through the real service path and seats the
/// bot in it through the real host member flow. Returns
/// `(space_id, identity_member_id, seat_conversation_id)`.
async fn ensure_space_and_seat_bot(
    fx: &E2eFixture,
    project_id: Uuid,
    stage_key: &str,
    workspace_id: Uuid,
    bot_conversation: Uuid,
) -> (String, String, String) {
    let ensured = fx
        .service
        .ensure_stage_group_space(
            &project_id.to_string(),
            stage_key,
            Some(&workspace_id.to_string()),
        )
        .await
        .expect("ensure stage group space");
    let space_id = ensured.group_space_id.clone();
    host_add_space_member(&fx.writer, &space_id, bot_conversation, "Reviewer Bot", Uuid::new_v4())
        .await
        .expect("seat bot in group space");
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT member_id, conversation_id FROM collaboration_thread_members
         WHERE thread_id = ? AND status = 'active' LIMIT 1",
    )
    .bind(&space_id)
    .fetch_optional(&fx.writer)
    .await
    .expect("load seat");
    let (member_id, seat_conversation_id) = row.expect("bot seat exists");
    (space_id, member_id, seat_conversation_id)
}

fn artifact_anchor() -> ReviewAnnotationAnchor {
    ReviewAnnotationAnchor::Artifact(ReviewArtifactAnchor {
        v: 1,
        file_path: Some("report.md".into()),
    })
}

async fn create_annotation(fx: &E2eFixture, work_item_id: &str, body: &str) -> String {
    fx.service
        .create_review_annotation(CreateReviewAnnotationRequest {
            work_item_id: work_item_id.to_string(),
            artifact_id: None,
            anchor_kind: ReviewAnnotationAnchorKind::Artifact,
            anchor: artifact_anchor(),
            body: body.to_string(),
        })
        .await
        .expect("create annotation")
        .annotation
        .id
}

fn submit_req(work_item_id: &str, round: u32) -> SubmitReviewRequest {
    SubmitReviewRequest {
        work_item_id: work_item_id.to_string(),
        expected_round: round,
        decision: ReviewDecision::RequestChanges,
        rework_mode: Some(ReworkMode::Refine),
        target_kind: Some(ReviewTargetKind::Desk),
        target_member_id: None,
        instruction: Some("please refine the summary".into()),
        attachments: Vec::new(),
    }
}

async fn space_message_count(fx: &E2eFixture) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM collaboration_space_messages")
        .fetch_one(&fx.writer)
        .await
        .expect("count space messages")
}

/// Counts only messages posted in `space_id` that are NOT system lifecycle
/// notices (space creation and member seating post system messages carrying a
/// `spaceEvent` envelope payload — scaffolding rather than review delivery).
async fn non_system_message_count(fx: &E2eFixture, space_id: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM collaboration_space_messages
         WHERE space_id = ? AND envelope_json NOT LIKE '%\"spaceEvent\"%'",
    )
    .bind(space_id)
    .fetch_one(&fx.writer)
    .await
    .expect("count non-system space messages")
}

async fn submission_message_count(fx: &E2eFixture, submission_id: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM collaboration_space_messages WHERE id = ?")
        .bind(submission_id)
        .fetch_one(&fx.writer)
        .await
        .expect("count submission messages")
}

// ---------------------------------------------------------------------------
// Test A: desk-target request_changes — real post_to_space pipeline, payload
// content, ledger state, and retry idempotency.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn desk_target_request_changes_delivers_payload_and_retry_is_idempotent() {
    let fx = E2eFixture::new().await;
    let seeded = seed_project_workspace(&fx).await;
    let (work_item_id, stage_key) =
        seed_desk_work_item(&fx, seeded.project.id, WorkItemStatus::PendingApproval).await;
    // Seat one bot so the broadcast has a real recipient seat to route to.
    let bot = seed_bot_session(&fx, seeded.workspace.id, "Desk Bot").await;
    let (space_id, _member, seat_conversation) = ensure_space_and_seat_bot(
        &fx,
        seeded.project.id,
        &stage_key,
        seeded.workspace.id,
        bot,
    )
    .await;

    let open_body = "typo in the executive summary";
    let resolved_body = "this was already fixed last round";
    create_annotation(&fx, &work_item_id, open_body).await;
    let resolved_id = create_annotation(&fx, &work_item_id, resolved_body).await;
    fx.service
        .update_review_annotation(UpdateReviewAnnotationRequest {
            annotation_id: resolved_id,
            body: None,
            state: Some(ReviewAnnotationState::Resolved),
            anchor: None,
        })
        .await
        .expect("resolve annotation");

    let result = fx
        .service
        .submit_review(&fx.runtime.deps(), submit_req(&work_item_id, 1))
        .await
        .expect("submit review");

    // Ledger state: delivery succeeded post-commit.
    let submission = &result.submission;
    assert!(
        submission.delivered_at.is_some(),
        "desk delivery must be marked delivered"
    );
    assert!(submission.delivery_error.is_none());
    let message_id = submission
        .group_message_id
        .clone()
        .expect("group message id recorded");
    assert_eq!(
        result.work_item.status,
        WorkItemStatus::ChangesRequested,
        "work item transitions to changes_requested"
    );

    // Payload content: open annotation in, resolved annotation out, instruction in.
    let payload = &submission.payload_markdown;
    assert!(
        payload.contains("please refine the summary"),
        "payload carries the instruction: {payload}"
    );
    assert!(
        payload.contains(open_body),
        "payload carries the open annotation body: {payload}"
    );
    assert!(
        !payload.contains(resolved_body),
        "resolved annotations must not be rendered: {payload}"
    );

    // Real post_to_space effects: exactly one space message keyed by the
    // submission id (the delivery operation id), in the ensured group space.
    assert_eq!(message_id, submission.id, "message id is the operation id");
    let row: (String, String) = sqlx::query_as(
        "SELECT space_id, envelope_json FROM collaboration_space_messages WHERE id = ?",
    )
    .bind(&message_id)
    .fetch_one(&fx.writer)
    .await
    .expect("space message row exists");
    assert_eq!(row.0, space_id, "message landed in the stage group space");
    assert!(
        row.1.contains(open_body),
        "stored envelope carries the payload content"
    );

    // The broadcast delivery was routed to the bot's seat conversation.
    let deliveries: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT conversation_id, operation_id FROM collaboration_space_deliveries WHERE space_message_id = ?",
    )
    .bind(&message_id)
    .fetch_all(&fx.writer)
    .await
    .expect("load deliveries");
    assert_eq!(
        deliveries.len(),
        1,
        "exactly one seated agent receives the broadcast"
    );
    assert_eq!(deliveries[0].0, seat_conversation);
    // The delivery row's operation id is the per-target idempotency key
    // `v5(message_id:conversation_id)` (see `delivery_operation_id` in the
    // collaboration receipts module) — derived from the submission id, so a
    // retried post of the same operation can never double-enqueue a target.
    let expected_delivery_op = Uuid::new_v5(
        &Uuid::NAMESPACE_OID,
        format!("{}:{}", submission.id, seat_conversation).as_bytes(),
    );
    assert_eq!(
        deliveries[0].1.as_deref(),
        Some(expected_delivery_op.to_string().as_str()),
        "delivery row carries the derived per-target idempotency key"
    );

    // Retry of an already delivered submission is a strict no-op: the message
    // count in the space must not move.
    let messages_before = non_system_message_count(&fx, &space_id).await;
    let retried = fx
        .service
        .retry_review_delivery(&fx.runtime.deps(), &submission.id)
        .await
        .expect("retry delivery");
    assert!(retried.delivered_at.is_some());
    assert_eq!(messages_before, 1, "exactly one delivered review message");
    assert_eq!(
        non_system_message_count(&fx, &space_id).await,
        messages_before,
        "idempotent retry must not post a second message"
    );
}

// ---------------------------------------------------------------------------
// Test B: bot-target delivery routes to exactly the target member's seat.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn bot_target_delivery_routes_to_member_seat() {
    let fx = E2eFixture::new().await;
    let seeded = seed_project_workspace(&fx).await;
    let (work_item_id, stage_key) =
        seed_desk_work_item(&fx, seeded.project.id, WorkItemStatus::PendingApproval).await;
    let bot = seed_bot_session(&fx, seeded.workspace.id, "Target Bot").await;
    let (_space, member_id, seat_conversation) = ensure_space_and_seat_bot(
        &fx,
        seeded.project.id,
        &stage_key,
        seeded.workspace.id,
        bot,
    )
    .await;

    let mut req = submit_req(&work_item_id, 1);
    req.target_kind = Some(ReviewTargetKind::Bot);
    req.target_member_id = Some(member_id.clone());
    let result = fx
        .service
        .submit_review(&fx.runtime.deps(), req)
        .await
        .expect("submit bot-targeted review");

    let submission = &result.submission;
    assert!(submission.delivered_at.is_some());
    assert_eq!(submission.target_member_id.as_deref(), Some(member_id.as_str()));
    let message_id = submission
        .group_message_id
        .clone()
        .expect("group message id");

    let deliveries: Vec<String> = sqlx::query_scalar(
        "SELECT conversation_id FROM collaboration_space_deliveries WHERE space_message_id = ?",
    )
    .bind(&message_id)
    .fetch_all(&fx.writer)
    .await
    .expect("load deliveries");
    assert_eq!(
        deliveries,
        vec![seat_conversation.clone()],
        "bot-targeted delivery routes to exactly the member's seat conversation"
    );

    // The envelope content is the payload markdown.
    let envelope: String =
        sqlx::query_scalar("SELECT envelope_json FROM collaboration_space_messages WHERE id = ?")
            .bind(&message_id)
            .fetch_one(&fx.writer)
            .await
            .expect("load envelope");
    assert!(
        envelope.contains("please refine the summary"),
        "targeted message carries the payload: {envelope}"
    );
}

// ---------------------------------------------------------------------------
// Test C: legacy `legacy-session:<uuid>` target — first-write materialization
// plus real durable conversation input through ConversationInputControl.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn legacy_session_target_materializes_and_enqueues_durable_input() {
    let fx = E2eFixture::new().await;
    let seeded = seed_project_workspace(&fx).await;
    let session_id = seed_bot_session(&fx, seeded.workspace.id, "Legacy Session").await;
    sqlx::query("UPDATE sessions SET status = 'inreview' WHERE id = ?")
        .bind(session_id)
        .execute(&fx.writer)
        .await
        .expect("move session to inreview");

    let virtual_id = format!("legacy-session:{session_id}");
    let mut req = submit_req(&virtual_id, 1);
    req.target_kind = Some(ReviewTargetKind::Conversation);
    let result = fx
        .service
        .submit_review(&fx.runtime.deps(), req)
        .await
        .expect("submit legacy conversation review");

    // First write materialized the virtual id into a real work item.
    let materialized: Option<(String,)> =
        sqlx::query_as("SELECT id FROM work_items WHERE legacy_session_id = ?")
            .bind(session_id.to_string())
            .fetch_optional(&fx.writer)
            .await
            .expect("query materialized work item");
    let (real_id,) = materialized.expect("legacy session materialized on first write");
    assert_eq!(result.work_item_id, real_id);

    let submission = &result.submission;
    assert_eq!(
        submission.target_conversation_id.as_deref(),
        Some(session_id.to_string().as_str()),
        "conversation target persisted"
    );
    assert!(
        submission.delivered_at.is_some(),
        "conversation delivery completes once the durable input is queued"
    );
    assert!(
        submission.group_message_id.is_none(),
        "conversation delivery never posts to a group space"
    );
    assert_eq!(
        space_message_count(&fx).await,
        0,
        "no group-space message may exist for conversation delivery"
    );

    // The REAL ConversationInputControl::submit persisted exactly one durable
    // input keyed by the submission id. NOTE on scope: the production sink then
    // kicks `dispatch_next_queued_input`, which cannot launch a real agent in
    // this fixture (the host points at a nonexistent binary); that failure is
    // warn-only by design, so the durable input row — the actual delivery
    // contract — is what we assert here, as the task requires.
    let rows: Vec<(Uuid, String, String)> = sqlx::query_as(
        "SELECT operation_id, status, payload_json FROM conversation_inputs WHERE conversation_id = ?",
    )
    .bind(session_id)
    .fetch_all(&fx.writer)
    .await
    .expect("load conversation inputs");
    assert_eq!(rows.len(), 1, "exactly one durable input row");
    let (operation_id, _status, payload_json) = &rows[0];
    assert_eq!(
        *operation_id,
        Uuid::parse_str(&submission.id).expect("submission id is a uuid"),
        "durable input is keyed by the submission operation id"
    );
    assert!(
        payload_json.contains("please refine the summary"),
        "durable input payload carries the review instruction: {payload_json}"
    );
}

// ---------------------------------------------------------------------------
// Test D: delivery failure (unseated bot) records a retryable error, then
// retry_delivery recovers after the bot is seated.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn bot_delivery_failure_is_retryable_and_recovers_after_seating() {
    let fx = E2eFixture::new().await;
    let seeded = seed_project_workspace(&fx).await;
    let (work_item_id, _stage_key) =
        seed_desk_work_item(&fx, seeded.project.id, WorkItemStatus::PendingApproval).await;

    // The target member identity exists but has NO seat in the group space.
    // The id is the deterministic identity id of the bot's root conversation,
    // so seating that same conversation later reuses this very member row
    // (`ensure_member_for_conversation` returns the existing row) — exactly how
    // production seats a pre-registered bot.
    let bot = seed_bot_session(&fx, seeded.workspace.id, "Unseated Bot").await;
    let member_id = db::models::collaboration_identity::member_id_for_conversation(bot);
    sqlx::query(
        "INSERT INTO collaboration_members (id, name, agent, created_at)
         VALUES (?, 'Unseated Bot', 'codex', datetime('now', 'subsec'))",
    )
    .bind(&member_id)
    .execute(&fx.writer)
    .await
    .expect("insert member identity without a seat");

    let mut req = submit_req(&work_item_id, 1);
    req.target_kind = Some(ReviewTargetKind::Bot);
    req.target_member_id = Some(member_id.clone());
    let result = fx
        .service
        .submit_review(&fx.runtime.deps(), req)
        .await
        .expect("submit must succeed even when delivery fails");

    // The immutable ledger committed; only the delivery failed.
    let submission = &result.submission;
    assert!(
        submission.delivered_at.is_none(),
        "failed delivery must not be marked delivered"
    );
    let error = submission
        .delivery_error
        .clone()
        .expect("delivery error recorded");
    assert!(
        error.starts_with("not_found"),
        "unseated bot yields the retryable not_found error, got: {error}"
    );
    assert_eq!(
        result.work_item.status,
        WorkItemStatus::ChangesRequested,
        "delivery failure never rolls back the ledger transition"
    );
    assert_eq!(
        submission_message_count(&fx, &submission.id).await,
        0,
        "no message was posted while the seat was missing"
    );

    // A retry while the seat is still missing fails again without posting.
    let still_failing = fx
        .service
        .retry_review_delivery(&fx.runtime.deps(), &submission.id)
        .await
        .expect("retry returns the submission, error is ledger metadata");
    assert!(still_failing.delivered_at.is_none());
    assert!(still_failing.delivery_error.is_some());
    assert_eq!(submission_message_count(&fx, &submission.id).await, 0);

    // Seat the bot through the real member flow, then retry: the delivery
    // target is re-resolved fresh, so the same submission now delivers. The
    // group space already exists (it was ensured during the failed submit), so
    // seating goes straight through the real host member flow against it.
    let space_id: String = sqlx::query_scalar(
        "SELECT group_space_id FROM desk_stages WHERE project_id = ? AND stage_key = 'analysis'",
    )
    .bind(seeded.project.id.to_string())
    .fetch_one(&fx.writer)
    .await
    .expect("group space was ensured during submit");
    host_add_space_member(&fx.writer, &space_id, bot, "Unseated Bot", Uuid::new_v4())
        .await
        .expect("seat bot");
    let (seat_member, seat_conversation): (String, String) = sqlx::query_as(
        "SELECT member_id, conversation_id FROM collaboration_thread_members
         WHERE thread_id = ? AND status = 'active' LIMIT 1",
    )
    .bind(&space_id)
    .fetch_one(&fx.writer)
    .await
    .expect("load seat");
    assert_eq!(
        seat_member, member_id,
        "seating the bot's conversation reuses the targeted member identity"
    );

    let recovered = fx
        .service
        .retry_review_delivery(&fx.runtime.deps(), &submission.id)
        .await
        .expect("retry delivery after seating");
    assert!(
        recovered.delivered_at.is_some(),
        "retry after seating delivers"
    );
    assert!(
        recovered.delivery_error.is_none(),
        "successful retry clears the recorded error"
    );
    assert_eq!(
        submission_message_count(&fx, &submission.id).await,
        1,
        "exactly one message exists after recovery"
    );
    let deliveries: Vec<String> = sqlx::query_scalar(
        "SELECT conversation_id FROM collaboration_space_deliveries
         WHERE space_message_id = ?",
    )
    .bind(recovered.group_message_id.as_deref().unwrap_or_default())
    .fetch_all(&fx.writer)
    .await
    .expect("load deliveries");
    assert_eq!(
        deliveries,
        vec![seat_conversation.clone()],
        "recovered delivery routes to the newly seated conversation"
    );

    // A further retry is a no-op now that delivered_at is set.
    let again = fx
        .service
        .retry_review_delivery(&fx.runtime.deps(), &submission.id)
        .await
        .expect("second retry");
    assert!(again.delivered_at.is_some());
    assert_eq!(submission_message_count(&fx, &submission.id).await, 1);
}

// ---------------------------------------------------------------------------
// Test E: lifecycle transitions with inbox grouping —
// changes_requested → pending_approval → completed → archived.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn lifecycle_transitions_flow_through_inbox_groups() {
    let fx = E2eFixture::new().await;
    let seeded = seed_project_workspace(&fx).await;
    let (work_item_id, _stage_key) =
        seed_desk_work_item(&fx, seeded.project.id, WorkItemStatus::PendingApproval).await;
    let project_id = seeded.project.id.to_string();

    // Round 1: request_changes moves the item into the changes-requested inbox group.
    let result = fx
        .service
        .submit_review(&fx.runtime.deps(), submit_req(&work_item_id, 1))
        .await
        .expect("round 1 request_changes");
    assert_eq!(result.work_item.status, WorkItemStatus::ChangesRequested);

    let inbox = fx
        .service
        .list_cross_project_inbox(Some(&project_id), true)
        .await
        .expect("inbox after request_changes");
    let item = inbox
        .items
        .iter()
        .find(|item| item.work_item.id == work_item_id)
        .expect("work item present in inbox");
    assert_eq!(item.work_item.status, WorkItemStatus::ChangesRequested);
    assert_eq!(inbox.changes_requested_count, 1);
    assert_eq!(inbox.pending_approval_count, 0);

    // Rework finishes: the item returns to pending_approval.
    fx.service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: work_item_id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("transition back to pending approval");
    let inbox = fx
        .service
        .list_cross_project_inbox(Some(&project_id), true)
        .await
        .expect("inbox after rework");
    let item = inbox
        .items
        .iter()
        .find(|item| item.work_item.id == work_item_id)
        .expect("work item still in inbox");
    assert_eq!(item.work_item.status, WorkItemStatus::PendingApproval);
    assert_eq!(inbox.pending_approval_count, 1);
    assert_eq!(inbox.changes_requested_count, 0);

    // Round 2: approve completes the item; it only appears in the inbox when
    // completed items are included.
    let approved = execute_operations_desk_domain_command(
        &fx.service,
        &fx.runtime.deps(),
        &crate::HostEventBus::new(),
        application::DomainCommand::OpsDeskWorkItemTransition,
        serde_json::json!({ "workItemId": work_item_id, "targetStatus": "completed" }),
    )
    .await
    .expect("round 2 approve through the compatibility command");
    assert_eq!(approved["item"]["status"], "completed");
    let decision: String = sqlx::query_scalar(
        "SELECT decision FROM review_submissions WHERE work_item_id = ? AND review_round = 2",
    )
    .bind(&work_item_id)
    .fetch_one(&fx.writer)
    .await
    .expect("compatibility command records the same review decision");
    assert_eq!(decision, "approve");

    let inbox = fx
        .service
        .list_cross_project_inbox(Some(&project_id), true)
        .await
        .expect("inbox with completed");
    let item = inbox
        .items
        .iter()
        .find(|item| item.work_item.id == work_item_id)
        .expect("completed item listed when include_completed = true");
    assert_eq!(item.work_item.status, WorkItemStatus::Completed);
    assert_eq!(inbox.completed_count, 1);

    let inbox_active_only = fx
        .service
        .list_cross_project_inbox(Some(&project_id), false)
        .await
        .expect("inbox without completed");
    assert!(
        inbox_active_only
            .items
            .iter()
            .all(|item| item.work_item.id != work_item_id),
        "completed items are hidden when include_completed = false"
    );

    // Round 3: archive drops the item from every inbox grouping.
    let archived = fx
        .service
        .submit_review(&fx.runtime.deps(), {
            let mut req = submit_req(&work_item_id, 3);
            req.decision = ReviewDecision::Archive;
            req.rework_mode = None;
            req.target_kind = None;
            req.instruction = None;
            req
        })
        .await
        .expect("round 3 archive");
    assert_eq!(archived.work_item.status, WorkItemStatus::Archived);
    let inbox = fx
        .service
        .list_cross_project_inbox(Some(&project_id), true)
        .await
        .expect("inbox after archive");
    assert!(
        inbox
            .items
            .iter()
            .all(|item| item.work_item.id != work_item_id),
        "archived items never appear in the inbox"
    );
    assert_eq!(inbox.total_count, 0);
}
