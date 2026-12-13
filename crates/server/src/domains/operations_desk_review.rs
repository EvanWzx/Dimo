//! Thin domain command adapter for the Review Studio (`ops_desk.review.*` and
//! `ops_desk.review_annotation.*`, Iteration I8).
//!
//! Mirrors the existing `operations_desk.rs` adapter style: camelCase wire
//! keys with snake_case aliases, enum strings parsed through the api-types
//! `parse` constructors, `OperationsDeskError` mapped onto `ApplicationError`,
//! and `dimo://operations-desk-changed` emitted after every successful write.
//! Runtime concerns (git baseline, commit fence, delivery) arrive through the
//! injected `ReviewRuntimeDeps`; the production implementations live in
//! `operations_desk_review_runtime.rs`.

use api_types::{
    ReviewAnnotationAnchor, ReviewAnnotationAnchorKind, ReviewAnnotationState, ReviewDecision,
    ReviewImageRegionMutation, ReviewSide, ReviewSubmitAttachmentInput, ReviewTargetKind,
    ReworkMode,
};
use application::{ApplicationError, DomainCommand};
use conversations::operations_desk::{
    CreateReviewAnnotationRequest, ListReviewAnnotationsRequest, OperationsDeskService,
    ReviewFileBlobRequest, ReviewRuntimeDeps, SubmitReviewRequest, UpdateReviewAnnotationRequest,
};
use serde::Deserialize;
use serde_json::Value;

use super::{
    internal_error,
    operations_desk::{emit_ops_desk_changed, map_ops_desk_err},
    parse,
};
use crate::host::events::HostEventBus;

pub(crate) fn is_operations_desk_review_command(command: DomainCommand) -> bool {
    matches!(
        command,
        DomainCommand::OpsDeskReviewFiles
            | DomainCommand::OpsDeskReviewFileBlob
            | DomainCommand::OpsDeskReviewSubmit
            | DomainCommand::OpsDeskReviewRetryDelivery
            | DomainCommand::OpsDeskReviewImageRegion
            | DomainCommand::OpsDeskReviewAnnotationList
            | DomainCommand::OpsDeskReviewAnnotationCreate
            | DomainCommand::OpsDeskReviewAnnotationUpdate
            | DomainCommand::OpsDeskReviewAnnotationDelete
    )
}

fn bad_enum(type_name: &str, raw: &str) -> ApplicationError {
    ApplicationError::bad_request(format!("unrecognized {type_name} '{raw}'"))
}

fn parse_decision(raw: &str) -> Result<ReviewDecision, ApplicationError> {
    ReviewDecision::parse(raw).ok_or_else(|| bad_enum("ReviewDecision", raw))
}

fn parse_rework_mode(raw: &str) -> Result<ReworkMode, ApplicationError> {
    ReworkMode::parse(raw).ok_or_else(|| bad_enum("ReworkMode", raw))
}

fn parse_target_kind(raw: &str) -> Result<ReviewTargetKind, ApplicationError> {
    ReviewTargetKind::parse(raw).ok_or_else(|| bad_enum("ReviewTargetKind", raw))
}

fn parse_anchor_kind(raw: &str) -> Result<ReviewAnnotationAnchorKind, ApplicationError> {
    ReviewAnnotationAnchorKind::parse(raw)
        .ok_or_else(|| bad_enum("ReviewAnnotationAnchorKind", raw))
}

fn parse_annotation_state(raw: &str) -> Result<ReviewAnnotationState, ApplicationError> {
    ReviewAnnotationState::parse(raw).ok_or_else(|| bad_enum("ReviewAnnotationState", raw))
}

fn parse_side(raw: &str) -> Result<ReviewSide, ApplicationError> {
    ReviewSide::parse(raw).ok_or_else(|| bad_enum("ReviewSide", raw))
}

fn decode<T: serde::de::DeserializeOwned>(value: Value, what: &str) -> Result<T, ApplicationError> {
    serde_json::from_value(value)
        .map_err(|err| ApplicationError::bad_request(format!("invalid {what}: {err}")))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewFilesArgs {
    #[serde(alias = "work_item_id")]
    work_item_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewFileBlobArgs {
    #[serde(alias = "work_item_id")]
    work_item_id: String,
    #[serde(alias = "file_path")]
    file_path: String,
    side: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewSubmitArgs {
    #[serde(alias = "work_item_id")]
    work_item_id: String,
    #[serde(alias = "expected_round")]
    expected_round: u32,
    decision: String,
    #[serde(default, alias = "rework_mode")]
    rework_mode: Option<String>,
    #[serde(default, alias = "target_kind")]
    target_kind: Option<String>,
    #[serde(default, alias = "target_member_id")]
    target_member_id: Option<String>,
    #[serde(default)]
    instruction: Option<String>,
    #[serde(default)]
    attachments: Vec<ReviewSubmitAttachmentInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewRetryDeliveryArgs {
    #[serde(alias = "submission_id")]
    submission_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewAnnotationListArgs {
    #[serde(alias = "work_item_id")]
    work_item_id: String,
    #[serde(default, alias = "review_round")]
    review_round: Option<u32>,
    #[serde(default)]
    state: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewAnnotationCreateArgs {
    #[serde(alias = "work_item_id")]
    work_item_id: String,
    #[serde(default, alias = "artifact_id")]
    artifact_id: Option<String>,
    #[serde(alias = "anchor_kind")]
    anchor_kind: String,
    anchor: Value,
    body: String,
    #[serde(default, alias = "image_region_id")]
    image_region_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewImageRegionArgs {
    #[serde(alias = "work_item_id")]
    work_item_id: String,
    mutation: ReviewImageRegionMutation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewAnnotationUpdateArgs {
    #[serde(alias = "annotation_id")]
    annotation_id: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    anchor: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewAnnotationDeleteArgs {
    #[serde(alias = "annotation_id")]
    annotation_id: String,
}

pub(crate) async fn execute_operations_desk_review_command(
    service: &OperationsDeskService,
    deps: &ReviewRuntimeDeps<'_>,
    events: &HostEventBus,
    command: DomainCommand,
    args: Value,
) -> Result<Value, ApplicationError> {
    match command {
        DomainCommand::OpsDeskReviewFiles => {
            let parsed: ReviewFilesArgs = parse(args)?;
            let response = service
                .list_review_files(deps.git_base, &parsed.work_item_id)
                .await
                .map_err(map_ops_desk_err)?;
            serde_json::to_value(response).map_err(internal_error)
        }
        DomainCommand::OpsDeskReviewFileBlob => {
            let parsed: ReviewFileBlobArgs = parse(args)?;
            let response = service
                .get_review_file_blob(
                    deps.git_base,
                    ReviewFileBlobRequest {
                        work_item_id: parsed.work_item_id,
                        file_path: parsed.file_path,
                        side: parse_side(&parsed.side)?,
                    },
                )
                .await
                .map_err(map_ops_desk_err)?;
            serde_json::to_value(response).map_err(internal_error)
        }
        DomainCommand::OpsDeskReviewSubmit => {
            let parsed: ReviewSubmitArgs = parse(args)?;
            let result = service
                .submit_review(
                    deps,
                    SubmitReviewRequest {
                        work_item_id: parsed.work_item_id,
                        expected_round: parsed.expected_round,
                        decision: parse_decision(&parsed.decision)?,
                        rework_mode: parsed
                            .rework_mode
                            .as_deref()
                            .map(parse_rework_mode)
                            .transpose()?,
                        target_kind: parsed
                            .target_kind
                            .as_deref()
                            .map(parse_target_kind)
                            .transpose()?,
                        target_member_id: parsed.target_member_id,
                        instruction: parsed.instruction,
                        attachments: parsed.attachments,
                    },
                )
                .await
                .map_err(map_ops_desk_err)?;
            // The submission row is the source of truth even when its delivery
            // failed (`delivery_error` is set on it), so the event fires in
            // both cases — the inbox and review panes must refetch either way.
            emit_ops_desk_changed(events, &result.project_id, Some(&result.work_item_id));
            serde_json::to_value(result).map_err(internal_error)
        }
        DomainCommand::OpsDeskReviewRetryDelivery => {
            let parsed: ReviewRetryDeliveryArgs = parse(args)?;
            let submission = service
                .retry_review_delivery(deps, &parsed.submission_id)
                .await
                .map_err(map_ops_desk_err)?;
            // `ReviewSubmission` carries no project id; look the work item up
            // best-effort so the event still carries the full scope. A missing
            // lookup never fails the already-successful retry.
            match service.get_work_item(&submission.work_item_id).await {
                Ok(item) => {
                    emit_ops_desk_changed(events, &item.project_id, Some(&submission.work_item_id));
                }
                Err(err) => {
                    tracing::warn!(
                        work_item_id = %submission.work_item_id,
                        error = %err.message,
                        "review retry delivery succeeded but the work item lookup for the change event failed"
                    );
                }
            }
            serde_json::to_value(submission).map_err(internal_error)
        }
        DomainCommand::OpsDeskReviewAnnotationList => {
            let parsed: ReviewAnnotationListArgs = parse(args)?;
            let response = service
                .list_review_annotations(ListReviewAnnotationsRequest {
                    work_item_id: parsed.work_item_id,
                    review_round: parsed.review_round,
                    state: parsed
                        .state
                        .as_deref()
                        .map(parse_annotation_state)
                        .transpose()?,
                })
                .await
                .map_err(map_ops_desk_err)?;
            serde_json::to_value(response).map_err(internal_error)
        }
        DomainCommand::OpsDeskReviewAnnotationCreate => {
            let parsed: ReviewAnnotationCreateArgs = parse(args)?;
            let anchor: ReviewAnnotationAnchor = decode(parsed.anchor, "review annotation anchor")?;
            let request = CreateReviewAnnotationRequest {
                work_item_id: parsed.work_item_id,
                artifact_id: parsed.artifact_id,
                anchor_kind: parse_anchor_kind(&parsed.anchor_kind)?,
                anchor,
                body: parsed.body,
            };
            let result = match parsed.image_region_id {
                Some(id) => {
                    service
                        .create_review_annotation_on_region(request, &id)
                        .await
                }
                None => service.create_review_annotation(request).await,
            }
            .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &result.project_id, Some(&result.work_item_id));
            serde_json::to_value(result).map_err(internal_error)
        }
        DomainCommand::OpsDeskReviewAnnotationUpdate => {
            let parsed: ReviewAnnotationUpdateArgs = parse(args)?;
            let anchor = parsed
                .anchor
                .map(|raw| decode::<ReviewAnnotationAnchor>(raw, "review annotation anchor"))
                .transpose()?;
            let result = service
                .update_review_annotation(UpdateReviewAnnotationRequest {
                    annotation_id: parsed.annotation_id,
                    body: parsed.body,
                    state: parsed
                        .state
                        .as_deref()
                        .map(parse_annotation_state)
                        .transpose()?,
                    anchor,
                })
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &result.project_id, Some(&result.work_item_id));
            serde_json::to_value(result).map_err(internal_error)
        }
        DomainCommand::OpsDeskReviewImageRegion => {
            let parsed: ReviewImageRegionArgs = parse(args)?;
            let result = service
                .mutate_review_image_region(&parsed.work_item_id, parsed.mutation)
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &result.project_id, Some(&result.work_item_id));
            serde_json::to_value(result).map_err(internal_error)
        }
        DomainCommand::OpsDeskReviewAnnotationDelete => {
            let parsed: ReviewAnnotationDeleteArgs = parse(args)?;
            let result = service
                .delete_review_annotation(&parsed.annotation_id)
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &result.project_id, Some(&result.work_item_id));
            serde_json::to_value(result).map_err(internal_error)
        }
        other => Err(ApplicationError::bad_request(format!(
            "command '{other:?}' is not an operations desk review command"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use std::{path::Path, str::FromStr, sync::Mutex};

    use conversations::operations_desk::{
        ConversationDeliveryRequest, CreateWorkRequest, GroupSpaceDeliveryRequest,
        OperationsDeskError, ReviewCommitFence, ReviewDeliverySink, ReviewGitBaseResolver,
        ReviewGitFileDiff, TransitionWorkItemRequest,
    };
    use remote_protocol::ErrorCode;
    use serde_json::json;
    use sqlx::{
        SqlitePool,
        sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    };
    use uuid::Uuid;

    use super::*;
    use crate::host::events::OPERATIONS_DESK_CHANGED_EVENT;

    struct FakeResolver;

    #[async_trait::async_trait]
    impl ReviewGitBaseResolver for FakeResolver {
        async fn list_worktree_diffs(
            &self,
            _workspace_id: Uuid,
            _workspace_root: &Path,
        ) -> Result<Vec<ReviewGitFileDiff>, OperationsDeskError> {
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
        fail_group: bool,
    }

    #[async_trait::async_trait]
    impl ReviewDeliverySink for FakeDelivery {
        async fn deliver_to_group_space(
            &self,
            req: GroupSpaceDeliveryRequest,
        ) -> Result<String, OperationsDeskError> {
            self.group_calls.lock().expect("lock").push(req);
            if self.fail_group {
                return Err(OperationsDeskError::internal("simulated delivery failure"));
            }
            Ok("group-message-1".to_string())
        }

        async fn deliver_to_conversation(
            &self,
            _req: ConversationDeliveryRequest,
        ) -> Result<(), OperationsDeskError> {
            Ok(())
        }
    }

    struct Fakes {
        resolver: FakeResolver,
        fence: FakeFence,
        delivery: FakeDelivery,
    }

    impl Fakes {
        fn new(fail_group: bool) -> Self {
            Self {
                resolver: FakeResolver,
                fence: FakeFence,
                delivery: FakeDelivery {
                    group_calls: Mutex::new(Vec::new()),
                    fail_group,
                },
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

    async fn setup_test_pool() -> SqlitePool {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")
            .expect("sqlite options")
            .foreign_keys(false);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .expect("connect sqlite");
        sqlx::migrate!("../db/migrations")
            .run(&pool)
            .await
            .expect("run migrations");
        // Several migrations re-enable `PRAGMA foreign_keys`; the seeded test
        // rows intentionally reference not-yet-created parents (tasks), so the
        // harness keeps enforcement off like the sibling adapter tests do.
        sqlx::query("PRAGMA foreign_keys = OFF")
            .execute(&pool)
            .await
            .expect("disable foreign keys");
        pool
    }

    async fn execute(
        service: &OperationsDeskService,
        deps: &ReviewRuntimeDeps<'_>,
        events: &HostEventBus,
        command: DomainCommand,
        args: Value,
    ) -> Result<Value, ApplicationError> {
        execute_operations_desk_review_command(service, deps, events, command, args).await
    }

    /// Every review command must route and deserialize both camelCase and
    /// snake_case wire forms identically. Against an empty database the
    /// outcome is uniform (success for list-shaped reads on missing items is
    /// impossible, so both forms must fail with the exact same error code).
    #[tokio::test]
    async fn routes_all_commands_in_camel_and_snake_wire_forms() {
        let pool = setup_test_pool().await;
        let service = OperationsDeskService::new(pool);
        let fakes = Fakes::new(false);
        let deps = fakes.deps();
        let events = HostEventBus::new();

        let cases: [(DomainCommand, Value, Value); 8] = [
            (
                DomainCommand::OpsDeskReviewFiles,
                json!({ "workItemId": "wi-1" }),
                json!({ "work_item_id": "wi-1" }),
            ),
            (
                DomainCommand::OpsDeskReviewFileBlob,
                json!({ "workItemId": "wi-1", "filePath": "a.rs", "side": "new" }),
                json!({ "work_item_id": "wi-1", "file_path": "a.rs", "side": "new" }),
            ),
            (
                DomainCommand::OpsDeskReviewSubmit,
                json!({ "workItemId": "wi-1", "expectedRound": 1, "decision": "approve" }),
                json!({ "work_item_id": "wi-1", "expected_round": 1, "decision": "approve" }),
            ),
            (
                DomainCommand::OpsDeskReviewRetryDelivery,
                json!({ "submissionId": "sub-1" }),
                json!({ "submission_id": "sub-1" }),
            ),
            (
                DomainCommand::OpsDeskReviewAnnotationList,
                json!({ "workItemId": "wi-1", "reviewRound": 1, "state": "open" }),
                json!({ "work_item_id": "wi-1", "review_round": 1, "state": "open" }),
            ),
            (
                DomainCommand::OpsDeskReviewAnnotationCreate,
                json!({
                    "workItemId": "wi-1",
                    "anchorKind": "artifact",
                    "anchor": { "v": 1 },
                    "body": "note"
                }),
                json!({
                    "work_item_id": "wi-1",
                    "anchor_kind": "artifact",
                    "anchor": { "v": 1 },
                    "body": "note"
                }),
            ),
            (
                DomainCommand::OpsDeskReviewAnnotationUpdate,
                json!({ "annotationId": "ann-1", "body": "edit", "state": "resolved" }),
                json!({ "annotation_id": "ann-1", "body": "edit", "state": "resolved" }),
            ),
            (
                DomainCommand::OpsDeskReviewAnnotationDelete,
                json!({ "annotationId": "ann-1" }),
                json!({ "annotation_id": "ann-1" }),
            ),
        ];

        for (command, camel, snake) in cases {
            assert!(is_operations_desk_review_command(command));
            let camel_outcome = execute(&service, &deps, &events, command, camel).await;
            let snake_outcome = execute(&service, &deps, &events, command, snake).await;
            match (camel_outcome, snake_outcome) {
                (Ok(camel_value), Ok(snake_value)) => {
                    assert_eq!(camel_value, snake_value, "{command:?} wire forms diverge");
                }
                (Err(camel_err), Err(snake_err)) => {
                    assert_eq!(
                        camel_err.envelope().code,
                        snake_err.envelope().code,
                        "{command:?} wire forms diverge: {camel_err:?} vs {snake_err:?}"
                    );
                    // A deserialization failure would prove the alias wiring is
                    // broken; routing errors must come from the domain itself.
                    assert_ne!(
                        camel_err.envelope().code,
                        ErrorCode::BadRequest,
                        "{command:?} camelCase form failed to deserialize: {camel_err:?}"
                    );
                    assert_ne!(
                        snake_err.envelope().code,
                        ErrorCode::BadRequest,
                        "{command:?} snake_case form failed to deserialize: {snake_err:?}"
                    );
                }
                (camel, snake) => {
                    panic!("{command:?} wire forms diverge: {camel:?} vs {snake:?}");
                }
            }
        }
    }

    /// Seeds a desk work item in `pending_approval` with one claimed bot
    /// assignment, mirroring the conversations crate submit fixture.
    async fn seed_reviewable_work_item(
        pool: &SqlitePool,
        service: &OperationsDeskService,
    ) -> String {
        let project_uuid = Uuid::new_v4();
        let workspace_id = Uuid::new_v4();
        let root = tempfile::tempdir().expect("workspace tempdir");
        sqlx::query("INSERT INTO projects (id, name) VALUES (?, ?)")
            .bind(project_uuid)
            .bind("review-adapter-project")
            .execute(pool)
            .await
            .expect("insert project");
        sqlx::query(
            "INSERT INTO workspaces (id, project_id, task_id, branch, container_ref, use_worktree)
             VALUES (?, ?, ?, 'main', ?, 1)",
        )
        .bind(workspace_id)
        .bind(project_uuid)
        .bind(Uuid::new_v4())
        .bind(root.path().to_string_lossy().to_string())
        .execute(pool)
        .await
        .expect("insert workspace");
        let project_id = project_uuid.to_string();
        sqlx::query(
            "INSERT INTO collaboration_members (
                id, name, role_id, agent, model, project_id, department, write_access, created_at
             ) VALUES ('bot-rev', 'bot-rev', 'researcher', 'codex', NULL, ?, 'research', 'write_isolated', '2026-12-09T00:00:00Z')",
        )
        .bind(&project_id)
        .execute(pool)
        .await
        .expect("insert member");
        let created = service
            .create_work(CreateWorkRequest {
                project_id,
                title: "审阅适配器测试".to_string(),
                flow_blueprint_ref: None,
            })
            .await
            .expect("create work");
        let work_item_id = created.topology.works[0].bars[0].work_item_id.clone();
        sqlx::query(
            "INSERT INTO work_item_assignments (
                id, work_item_id, member_id, workspace_id, override_skills_json, override_mcps_json,
                write_access, claim_state, created_at, updated_at
             ) VALUES (?, ?, 'bot-rev', ?, '[]', '[]', 'write_isolated', 'claimed', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z')",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&work_item_id)
        .bind(workspace_id.to_string())
        .execute(pool)
        .await
        .expect("insert assignment");
        for status in [
            api_types::WorkItemStatus::Active,
            api_types::WorkItemStatus::PendingApproval,
        ] {
            service
                .transition_work_item(TransitionWorkItemRequest {
                    work_item_id: work_item_id.clone(),
                    target_status: status,
                    approval_note: None,
                })
                .await
                .expect("move to pending approval");
        }
        // Keep the tempdir alive for the duration of the test by leaking it:
        // the workspace root only matters to the git resolver, which is faked.
        std::mem::forget(root);
        work_item_id
    }

    #[tokio::test]
    async fn annotation_create_update_delete_emit_change_event() {
        let pool = setup_test_pool().await;
        let service = OperationsDeskService::new(pool.clone());
        let fakes = Fakes::new(false);
        let deps = fakes.deps();
        let events = HostEventBus::new();
        let mut rx = events.subscribe();
        let work_item_id = seed_reviewable_work_item(&pool, &service).await;

        let created = execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewAnnotationCreate,
            json!({
                "workItemId": work_item_id,
                "anchorKind": "artifact",
                "anchor": { "v": 1 },
                "body": "请修改这里"
            }),
        )
        .await
        .expect("create annotation");
        let annotation_id = created["annotation"]["id"]
            .as_str()
            .expect("annotation id")
            .to_string();
        let ev = rx.recv().await.expect("create emits event");
        assert_eq!(ev.channel, OPERATIONS_DESK_CHANGED_EVENT);
        assert_eq!(ev.payload["work_item_id"], work_item_id);

        execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewAnnotationUpdate,
            json!({ "annotationId": annotation_id, "state": "resolved" }),
        )
        .await
        .expect("update annotation");
        let ev = rx.recv().await.expect("update emits event");
        assert_eq!(ev.channel, OPERATIONS_DESK_CHANGED_EVENT);

        execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewAnnotationDelete,
            json!({ "annotationId": annotation_id }),
        )
        .await
        .expect("delete annotation");
        let ev = rx.recv().await.expect("delete emits event");
        assert_eq!(ev.channel, OPERATIONS_DESK_CHANGED_EVENT);
    }

    #[tokio::test]
    async fn read_commands_emit_no_events() {
        let pool = setup_test_pool().await;
        let service = OperationsDeskService::new(pool.clone());
        let fakes = Fakes::new(false);
        let deps = fakes.deps();
        let events = HostEventBus::new();
        let mut rx = events.subscribe();
        let work_item_id = seed_reviewable_work_item(&pool, &service).await;

        execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewFiles,
            json!({ "workItemId": work_item_id }),
        )
        .await
        .expect("list review files");
        execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewAnnotationList,
            json!({ "workItemId": work_item_id }),
        )
        .await
        .expect("list annotations");
        let blob_outcome = execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewFileBlob,
            json!({ "workItemId": work_item_id, "filePath": "missing.rs", "side": "new" }),
        )
        .await;
        // The file is not part of the (empty) review set, so the read fails —
        // either way it must not emit anything.
        assert!(blob_outcome.is_err());

        assert!(
            rx.try_recv().is_err(),
            "read commands must not emit operations-desk-changed"
        );
    }

    #[tokio::test]
    async fn submit_emits_event_even_when_delivery_fails() {
        let pool = setup_test_pool().await;
        let service = OperationsDeskService::new(pool.clone());
        let fakes = Fakes::new(true);
        let deps = fakes.deps();
        let events = HostEventBus::new();
        let mut rx = events.subscribe();
        let work_item_id = seed_reviewable_work_item(&pool, &service).await;

        let result = execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewSubmit,
            json!({
                "workItemId": work_item_id,
                "expectedRound": 1,
                "decision": "request_changes",
                "reworkMode": "refine",
                "targetKind": "desk",
                "instruction": "请按审阅意见修正"
            }),
        )
        .await
        .expect("submit succeeds even when delivery fails");
        assert!(
            result["submission"]["delivery_error"].is_string(),
            "delivery failure is recorded on the submission: {result}"
        );
        let ev = rx
            .recv()
            .await
            .expect("submit emits event despite delivery failure");
        assert_eq!(ev.channel, OPERATIONS_DESK_CHANGED_EVENT);
        assert_eq!(ev.payload["work_item_id"], work_item_id);
    }

    #[tokio::test]
    async fn error_mapping_covers_not_found_conflict_and_bad_request() {
        let pool = setup_test_pool().await;
        let service = OperationsDeskService::new(pool.clone());
        let fakes = Fakes::new(false);
        let deps = fakes.deps();
        let events = HostEventBus::new();

        // not_found: annotation operations on missing rows.
        let err = execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewAnnotationUpdate,
            json!({ "annotationId": "missing", "body": "x" }),
        )
        .await
        .expect_err("missing annotation");
        assert_eq!(err.envelope().code, ErrorCode::NotFound);

        // bad_request: malformed enum wire values.
        let err = execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewSubmit,
            json!({ "workItemId": "wi-1", "expectedRound": 1, "decision": "maybe" }),
        )
        .await
        .expect_err("bad decision enum");
        assert_eq!(err.envelope().code, ErrorCode::BadRequest);

        let err = execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewFileBlob,
            json!({ "workItemId": "wi-1", "filePath": "a.rs", "side": "sideways" }),
        )
        .await
        .expect_err("bad side enum");
        assert_eq!(err.envelope().code, ErrorCode::BadRequest);

        // conflict: a stale expected_round on a real work item.
        let work_item_id = seed_reviewable_work_item(&pool, &service).await;
        execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewSubmit,
            json!({
                "workItemId": work_item_id,
                "expectedRound": 1,
                "decision": "approve"
            }),
        )
        .await
        .expect("first round submits");
        let err = execute(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskReviewSubmit,
            json!({
                "workItemId": work_item_id,
                "expectedRound": 1,
                "decision": "approve"
            }),
        )
        .await
        .expect_err("stale expected_round must conflict");
        assert_eq!(err.envelope().code, ErrorCode::Conflict);
    }
}
