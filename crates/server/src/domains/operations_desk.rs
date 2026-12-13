//! Thin domain command adapter for `OperationsDesk` (`ops_desk.*`, Iteration I4).

use api_types::{
    WorkItemArtifactApprovalState, WorkItemArtifactSourceKind, WorkItemStatus, WriteAccess,
};
use application::{ApplicationError, DomainCommand};
use conversations::operations_desk::{
    AddWorkItemArtifactRequest, AssignWorkItemBotRequest, CreateMasterTalkRequest,
    CreateWorkItemRequest, CreateWorkRequest, OperationsDeskError, OperationsDeskService,
    ReviewArtifactRequest, ReviewRuntimeDeps, TransitionWorkItemRequest,
    operations_desk_changed_payload,
};
use deployment::Deployment;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{ServerApplicationDomains, internal_error, parse};
use crate::host::events::{HostEventBus, OPERATIONS_DESK_CHANGED_EVENT};

pub(crate) fn is_operations_desk_domain_command(command: DomainCommand) -> bool {
    if super::operations_desk_review::is_operations_desk_review_command(command) {
        return true;
    }
    matches!(
        command,
        DomainCommand::OpsDeskSnapshotGet
            | DomainCommand::OpsDeskWorkItemList
            | DomainCommand::OpsDeskWorkItemGet
            | DomainCommand::OpsDeskWorkItemCreate
            | DomainCommand::OpsDeskWorkItemTransition
            | DomainCommand::OpsDeskWorkItemAssign
            | DomainCommand::OpsDeskWorkItemRelease
            | DomainCommand::OpsDeskArtifactAdd
            | DomainCommand::OpsDeskArtifactProvenance
            | DomainCommand::OpsDeskArtifactReview
            | DomainCommand::OpsDeskStageEnsureGroupSpace
            | DomainCommand::OpsDeskMasterTalkList
            | DomainCommand::OpsDeskMasterTalkCreate
            | DomainCommand::OpsDeskMasterTalkRename
            | DomainCommand::OpsDeskMasterTalkArchive
            | DomainCommand::OpsDeskMasterTalkDelete
            | DomainCommand::OpsDeskTopologyGet
            | DomainCommand::OpsDeskWorkCreate
            | DomainCommand::OpsDeskInboxList
    )
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct OpsDeskInboxListArgs {
    #[serde(default, alias = "project_id")]
    project_id: Option<String>,
    #[serde(default = "default_true", alias = "include_completed")]
    include_completed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskSnapshotGetArgs {
    #[serde(alias = "project_id")]
    project_id: String,
    #[serde(default, alias = "include_archived")]
    include_archived: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskWorkItemListArgs {
    #[serde(alias = "project_id")]
    project_id: String,
    #[serde(default, alias = "status")]
    status: Option<String>,
    #[serde(default, alias = "include_archived")]
    include_archived: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskWorkItemGetArgs {
    #[serde(alias = "work_item_id", alias = "workItemId")]
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskWorkItemCreateArgs {
    #[serde(alias = "project_id")]
    project_id: String,
    title: String,
    #[serde(default)]
    summary: String,
    #[serde(default, alias = "desk_stage_id")]
    desk_stage_id: Option<String>,
    #[serde(default, alias = "created_by")]
    created_by: Option<String>,
    #[serde(default, alias = "initial_member_ids")]
    initial_member_ids: Vec<String>,
    #[serde(default, alias = "auto_activate")]
    auto_activate: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskWorkItemTransitionArgs {
    #[serde(alias = "work_item_id")]
    work_item_id: String,
    #[serde(alias = "target_status")]
    target_status: String,
    #[serde(default, alias = "approval_note")]
    approval_note: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskWorkItemAssignArgs {
    #[serde(alias = "work_item_id")]
    work_item_id: String,
    #[serde(alias = "member_id")]
    member_id: String,
    #[serde(default, alias = "agent_session_id")]
    agent_session_id: Option<String>,
    #[serde(default, alias = "agent_task_id")]
    agent_task_id: Option<String>,
    #[serde(default, alias = "workspace_id")]
    workspace_id: Option<String>,
    #[serde(default, alias = "override_skills")]
    override_skills: Vec<String>,
    #[serde(default, alias = "override_mcps")]
    override_mcps: Vec<String>,
    #[serde(default, alias = "write_access")]
    write_access: Option<String>,
    #[serde(default, alias = "auto_activate")]
    auto_activate: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskWorkItemReleaseArgs {
    #[serde(alias = "work_item_id")]
    work_item_id: String,
    #[serde(alias = "member_id")]
    member_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskTopologyGetArgs {
    #[serde(alias = "project_id")]
    project_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskWorkCreateArgs {
    #[serde(alias = "project_id")]
    project_id: String,
    title: String,
    #[serde(default, alias = "flow_blueprint_ref")]
    flow_blueprint_ref: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskArtifactAddArgs {
    #[serde(alias = "work_item_id")]
    work_item_id: String,
    #[serde(default, alias = "desk_stage_id")]
    desk_stage_id: Option<String>,
    #[serde(alias = "source_kind")]
    source_kind: String,
    title: String,
    #[serde(alias = "relative_path")]
    relative_path: String,
    #[serde(default, alias = "source_member_id")]
    source_member_id: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskArtifactProvenanceArgs {
    #[serde(alias = "artifact_id")]
    artifact_id: String,
    #[serde(default, alias = "project_id")]
    project_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskArtifactReviewArgs {
    #[serde(alias = "artifact_id")]
    artifact_id: String,
    decision: String,
    #[serde(default, alias = "approval_note")]
    approval_note: Option<String>,
    #[serde(default = "default_true", alias = "transition_work_item")]
    transition_work_item: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskStageEnsureGroupSpaceArgs {
    #[serde(alias = "project_id")]
    project_id: String,
    #[serde(alias = "stage_key")]
    stage_key: String,
    #[serde(default, alias = "workspace_id")]
    workspace_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskMasterTalkListArgs {
    #[serde(alias = "workspace_id")]
    workspace_id: String,
    #[serde(default, alias = "include_archived")]
    include_archived: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskMasterTalkCreateArgs {
    #[serde(alias = "workspace_id")]
    workspace_id: String,
    #[serde(default, alias = "project_id")]
    project_id: Option<String>,
    #[serde(default)]
    title: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskMasterTalkRenameArgs {
    #[serde(alias = "talk_id")]
    talk_id: String,
    title: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskMasterTalkArchiveArgs {
    #[serde(alias = "talk_id")]
    talk_id: String,
    #[serde(default = "default_true")]
    archived: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpsDeskMasterTalkDeleteArgs {
    #[serde(alias = "talk_id")]
    talk_id: String,
}

pub(super) fn map_ops_desk_err(err: OperationsDeskError) -> ApplicationError {
    match err.code {
        "invalid_argument" => ApplicationError::bad_request(err.message),
        "not_found" => ApplicationError::not_found(err.message),
        "conflict" => ApplicationError::conflict(err.message),
        _ => internal_error(err.message),
    }
}

pub(super) fn emit_ops_desk_changed(events: &HostEventBus, project_id: &str, work_item_id: Option<&str>) {
    events.emit(
        OPERATIONS_DESK_CHANGED_EVENT,
        operations_desk_changed_payload(project_id, work_item_id),
    );
}

pub(crate) async fn execute_operations_desk_domain_command(
    service: &OperationsDeskService,
    deps: &ReviewRuntimeDeps<'_>,
    events: &HostEventBus,
    command: DomainCommand,
    args: Value,
) -> Result<Value, ApplicationError> {
    if super::operations_desk_review::is_operations_desk_review_command(command) {
        return super::operations_desk_review::execute_operations_desk_review_command(
            service, deps, events, command, args,
        )
        .await;
    }
    match command {
        DomainCommand::OpsDeskInboxList => {
            let parsed: OpsDeskInboxListArgs = if args.is_null() {
                OpsDeskInboxListArgs {
                    project_id: None,
                    include_completed: true,
                }
            } else {
                parse(args)?
            };
            let inbox = service
                .list_cross_project_inbox(parsed.project_id.as_deref(), parsed.include_completed)
                .await
                .map_err(map_ops_desk_err)?;
            serde_json::to_value(inbox).map_err(internal_error)
        }
        DomainCommand::OpsDeskSnapshotGet => {
            let parsed: OpsDeskSnapshotGetArgs = parse(args)?;
            let snapshot = service
                .get_snapshot(&parsed.project_id, parsed.include_archived)
                .await
                .map_err(map_ops_desk_err)?;
            serde_json::to_value(snapshot).map_err(internal_error)
        }
        DomainCommand::OpsDeskWorkItemList => {
            let parsed: OpsDeskWorkItemListArgs = parse(args)?;
            let status = match parsed
                .status
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(raw) => Some(WorkItemStatus::parse(raw).ok_or_else(|| {
                    ApplicationError::bad_request(format!("unrecognized WorkItemStatus '{raw}'"))
                })?),
                None => None,
            };
            let items = service
                .list_work_items(&parsed.project_id, status, parsed.include_archived)
                .await
                .map_err(map_ops_desk_err)?;
            Ok(json!({ "items": items }))
        }
        DomainCommand::OpsDeskWorkItemGet => {
            let parsed: OpsDeskWorkItemGetArgs = parse(args)?;
            let item = service
                .get_work_item(&parsed.id)
                .await
                .map_err(map_ops_desk_err)?;
            Ok(json!({ "item": item }))
        }
        DomainCommand::OpsDeskWorkItemCreate => {
            let parsed: OpsDeskWorkItemCreateArgs = parse(args)?;
            let item = service
                .create_work_item(CreateWorkItemRequest {
                    project_id: parsed.project_id,
                    title: parsed.title,
                    summary: parsed.summary,
                    desk_stage_id: parsed.desk_stage_id,
                    created_by: parsed.created_by,
                    initial_member_ids: parsed.initial_member_ids,
                    auto_activate: parsed.auto_activate,
                })
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &item.project_id, Some(&item.id));
            Ok(json!({ "item": item }))
        }
        DomainCommand::OpsDeskWorkItemTransition => {
            let parsed: OpsDeskWorkItemTransitionArgs = parse(args)?;
            let target_status = WorkItemStatus::parse(&parsed.target_status).ok_or_else(|| {
                ApplicationError::bad_request(format!(
                    "unrecognized WorkItemStatus '{}'",
                    parsed.target_status
                ))
            })?;
            let item = service
                .transition_work_item_with_review(deps, TransitionWorkItemRequest {
                    work_item_id: parsed.work_item_id,
                    target_status,
                    approval_note: parsed.approval_note,
                })
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &item.project_id, Some(&item.id));
            Ok(json!({ "item": item }))
        }
        DomainCommand::OpsDeskWorkItemAssign => {
            let parsed: OpsDeskWorkItemAssignArgs = parse(args)?;
            let write_access = match parsed
                .write_access
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(raw) => Some(WriteAccess::parse(raw).ok_or_else(|| {
                    ApplicationError::bad_request(format!("unrecognized WriteAccess '{raw}'"))
                })?),
                None => None,
            };
            let item = service
                .assign_bot(AssignWorkItemBotRequest {
                    work_item_id: parsed.work_item_id,
                    member_id: parsed.member_id,
                    agent_session_id: parsed.agent_session_id,
                    agent_task_id: parsed.agent_task_id,
                    workspace_id: parsed.workspace_id,
                    override_skills: parsed.override_skills,
                    override_mcps: parsed.override_mcps,
                    write_access,
                    auto_activate: parsed.auto_activate,
                })
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &item.project_id, Some(&item.id));
            Ok(json!({ "item": item }))
        }
        DomainCommand::OpsDeskWorkItemRelease => {
            let parsed: OpsDeskWorkItemReleaseArgs = parse(args)?;
            let item = service
                .release_bot(&parsed.work_item_id, &parsed.member_id)
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &item.project_id, Some(&item.id));
            Ok(json!({ "item": item }))
        }
        DomainCommand::OpsDeskArtifactAdd => {
            let parsed: OpsDeskArtifactAddArgs = parse(args)?;
            let source_kind =
                WorkItemArtifactSourceKind::parse(&parsed.source_kind).ok_or_else(|| {
                    ApplicationError::bad_request(format!(
                        "unrecognized WorkItemArtifactSourceKind '{}'",
                        parsed.source_kind
                    ))
                })?;
            let item = service
                .add_artifact(AddWorkItemArtifactRequest {
                    work_item_id: parsed.work_item_id,
                    desk_stage_id: parsed.desk_stage_id,
                    source_kind,
                    title: parsed.title,
                    relative_path: parsed.relative_path,
                    source_member_id: parsed.source_member_id,
                })
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &item.project_id, Some(&item.id));
            Ok(json!({ "item": item }))
        }
        DomainCommand::OpsDeskTopologyGet => {
            let parsed: OpsDeskTopologyGetArgs = parse(args)?;
            let topology = service
                .get_topology(&parsed.project_id)
                .await
                .map_err(map_ops_desk_err)?;
            serde_json::to_value(topology).map_err(internal_error)
        }
        DomainCommand::OpsDeskArtifactProvenance => {
            let parsed: OpsDeskArtifactProvenanceArgs = parse(args)?;
            let provenance = service
                .inspect_artifact_provenance(&parsed.artifact_id, parsed.project_id.as_deref())
                .await
                .map_err(map_ops_desk_err)?;
            serde_json::to_value(provenance).map_err(internal_error)
        }
        DomainCommand::OpsDeskArtifactReview => {
            let parsed: OpsDeskArtifactReviewArgs = parse(args)?;
            let decision =
                WorkItemArtifactApprovalState::parse(&parsed.decision).ok_or_else(|| {
                    ApplicationError::bad_request(format!(
                        "unrecognized WorkItemArtifactApprovalState '{}'",
                        parsed.decision
                    ))
                })?;
            let result = service
                .review_artifact_with_deps(deps, ReviewArtifactRequest {
                    artifact_id: parsed.artifact_id,
                    decision,
                    approval_note: parsed.approval_note,
                    transition_work_item: parsed.transition_work_item,
                })
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(
                events,
                &result.work_item.project_id,
                Some(&result.work_item.id),
            );
            serde_json::to_value(result).map_err(internal_error)
        }
        DomainCommand::OpsDeskStageEnsureGroupSpace => {
            let parsed: OpsDeskStageEnsureGroupSpaceArgs = parse(args)?;
            let project_id = parsed.project_id.clone();
            let result = service
                .ensure_stage_group_space(
                    &parsed.project_id,
                    &parsed.stage_key,
                    parsed.workspace_id.as_deref(),
                )
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &project_id, None);
            serde_json::to_value(result).map_err(internal_error)
        }
        DomainCommand::OpsDeskMasterTalkList => {
            let parsed: OpsDeskMasterTalkListArgs = parse(args)?;
            let talks = service
                .list_master_talks(&parsed.workspace_id, parsed.include_archived)
                .await
                .map_err(map_ops_desk_err)?;
            Ok(json!({ "talks": talks }))
        }
        DomainCommand::OpsDeskMasterTalkCreate => {
            let parsed: OpsDeskMasterTalkCreateArgs = parse(args)?;
            let talk = service
                .create_master_talk(CreateMasterTalkRequest {
                    workspace_id: parsed.workspace_id,
                    project_id: parsed.project_id,
                    title: parsed.title,
                })
                .await
                .map_err(map_ops_desk_err)?;
            serde_json::to_value(talk).map_err(internal_error)
        }
        DomainCommand::OpsDeskMasterTalkRename => {
            let parsed: OpsDeskMasterTalkRenameArgs = parse(args)?;
            let talk = service
                .rename_master_talk(&parsed.talk_id, &parsed.title)
                .await
                .map_err(map_ops_desk_err)?;
            serde_json::to_value(talk).map_err(internal_error)
        }
        DomainCommand::OpsDeskMasterTalkArchive => {
            let parsed: OpsDeskMasterTalkArchiveArgs = parse(args)?;
            let talk = service
                .set_master_talk_archived(&parsed.talk_id, parsed.archived)
                .await
                .map_err(map_ops_desk_err)?;
            serde_json::to_value(talk).map_err(internal_error)
        }
        DomainCommand::OpsDeskMasterTalkDelete => {
            let parsed: OpsDeskMasterTalkDeleteArgs = parse(args)?;
            service
                .delete_master_talk(&parsed.talk_id)
                .await
                .map_err(map_ops_desk_err)?;
            Ok(json!({ "deleted": true }))
        }
        DomainCommand::OpsDeskWorkCreate => {
            let parsed: OpsDeskWorkCreateArgs = parse(args)?;
            let project_id = parsed.project_id.clone();
            let result = service
                .create_work(CreateWorkRequest {
                    project_id: parsed.project_id,
                    title: parsed.title,
                    flow_blueprint_ref: parsed.flow_blueprint_ref,
                })
                .await
                .map_err(map_ops_desk_err)?;
            emit_ops_desk_changed(events, &project_id, None);
            serde_json::to_value(result).map_err(internal_error)
        }
        _ => unreachable!("non-ops_desk command routed to execute_operations_desk_domain_command"),
    }
}

impl ServerApplicationDomains {
    pub(crate) async fn execute_operations_desk_command(
        &self,
        command: DomainCommand,
        args: Value,
    ) -> Result<Value, ApplicationError> {
        let service = OperationsDeskService::with_pools(
            self.reader_pool().clone(),
            self.writer_pool().clone(),
        );
        let runtime = super::operations_desk_review_runtime::ServerReviewRuntime::new(
            self.reader_pool().clone(),
            self.writer_pool().clone(),
            self.conversations.clone(),
            self.deployment.git().clone(),
            self.deployment.db().writer().clone(),
        );
        let deps = runtime.deps();
        execute_operations_desk_domain_command(&service, &deps, &self.events, command, args).await
    }
}

#[cfg(test)]
mod tests {
    use std::str::FromStr;

    use sqlx::{
        SqlitePool,
        sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    };

    use super::*;
    use conversations::operations_desk::{
        ConversationDeliveryRequest, GroupSpaceDeliveryRequest, ReviewCommitFence,
        ReviewDeliverySink, ReviewGitBaseResolver, ReviewGitFileDiff,
    };

    struct TestReviewGit;

    #[async_trait::async_trait]
    impl ReviewGitBaseResolver for TestReviewGit {
        async fn list_worktree_diffs(
            &self,
            _workspace_id: uuid::Uuid,
            _workspace_root: &std::path::Path,
        ) -> Result<Vec<ReviewGitFileDiff>, OperationsDeskError> {
            Ok(Vec::new())
        }
    }

    struct TestReviewFence;

    #[async_trait::async_trait]
    impl ReviewCommitFence for TestReviewFence {
        async fn wait_visible(&self) -> Result<(), OperationsDeskError> {
            Ok(())
        }
    }

    struct TestReviewDelivery;

    #[async_trait::async_trait]
    impl ReviewDeliverySink for TestReviewDelivery {
        async fn deliver_to_group_space(
            &self,
            _req: GroupSpaceDeliveryRequest,
        ) -> Result<String, OperationsDeskError> {
            Ok("group-message-test".to_string())
        }

        async fn deliver_to_conversation(
            &self,
            _req: ConversationDeliveryRequest,
        ) -> Result<(), OperationsDeskError> {
            Ok(())
        }
    }

    fn test_review_deps<'a>(
        git: &'a TestReviewGit,
        fence: &'a TestReviewFence,
        delivery: &'a TestReviewDelivery,
    ) -> ReviewRuntimeDeps<'a> {
        ReviewRuntimeDeps {
            git_base: git,
            commit_fence: fence,
            delivery,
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
        sqlx::query(
            "INSERT INTO collaboration_members (
                id, name, role_id, agent, model, created_at, project_id, department, write_access
             ) VALUES ('bot-srv-1', '架构顾问', 'architect', 'codex', NULL, '2026-12-05T00:00:00Z', 'proj-srv', 'architecture', 'read_only')",
        )
        .execute(&pool)
        .await
        .expect("seed bot");
        pool
    }

    #[tokio::test]
    async fn adapter_dispatches_ops_desk_commands_and_emits_host_events() {
        let pool = setup_test_pool().await;
        let service = OperationsDeskService::new(pool);
        let events = HostEventBus::new();
        let review_git = TestReviewGit;
        let review_fence = TestReviewFence;
        let review_delivery = TestReviewDelivery;
        let deps = test_review_deps(&review_git, &review_fence, &review_delivery);
        let mut rx = events.subscribe();

        let created = execute_operations_desk_domain_command(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskWorkItemCreate,
            json!({
                "projectId": "proj-srv",
                "title": "Server 适配器 dispatch 验证",
                "summary": "验证命令派发与 HostEventBus 推送"
            }),
        )
        .await
        .expect("create work item via adapter");
        let work_item_id = created["item"]["id"]
            .as_str()
            .expect("created work item id")
            .to_string();

        let ev1 = rx.recv().await.expect("event emitted on create");
        assert_eq!(ev1.channel, OPERATIONS_DESK_CHANGED_EVENT);
        assert_eq!(ev1.payload["project_id"], "proj-srv");
        assert_eq!(ev1.payload["work_item_id"], work_item_id);

        // Assign Bot & activate -> emits event
        let assigned = execute_operations_desk_domain_command(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskWorkItemAssign,
            json!({
                "workItemId": work_item_id,
                "memberId": "bot-srv-1",
                "autoActivate": true
            }),
        )
        .await
        .expect("assign via adapter");
        assert_eq!(assigned["item"]["status"], "active");
        let ev2 = rx.recv().await.expect("event emitted on assign");
        assert_eq!(ev2.channel, OPERATIONS_DESK_CHANGED_EVENT);

        // Invalid status string rejected with bad request
        let bad = execute_operations_desk_domain_command(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskWorkItemTransition,
            json!({
                "workItemId": work_item_id,
                "targetStatus": "not_a_status"
            }),
        )
        .await;
        assert!(bad.is_err());

        // Snapshot reflects created item and bot
        let snap = execute_operations_desk_domain_command(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskSnapshotGet,
            json!({ "projectId": "proj-srv" }),
        )
        .await
        .expect("snapshot via adapter");
        assert_eq!(snap["total_count"], 1);
        assert_eq!(snap["available_bots"][0]["id"], "bot-srv-1");
    }

    #[tokio::test]
    async fn adapter_dispatches_topology_get_and_work_create_with_snake_and_camel_args() {
        let pool = setup_test_pool().await;
        let project_uuid = uuid::Uuid::new_v4();
        sqlx::query("INSERT INTO projects (id, name) VALUES (?, ?)")
            .bind(project_uuid)
            .bind("quant-analysis")
            .execute(&pool)
            .await
            .expect("seed project");
        let project_id = project_uuid.to_string();
        let service = OperationsDeskService::new(pool);
        let events = HostEventBus::new();
        let review_git = TestReviewGit;
        let review_fence = TestReviewFence;
        let review_delivery = TestReviewDelivery;
        let deps = test_review_deps(&review_git, &review_fence, &review_delivery);
        let mut rx = events.subscribe();

        // work.create accepts snake_case args and emits the invalidation event.
        let created = execute_operations_desk_domain_command(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskWorkCreate,
            json!({
                "project_id": project_id,
                "title": "公司 A 量化分析"
            }),
        )
        .await
        .expect("work.create via adapter");
        assert!(created["work_id"].is_string());
        assert_eq!(
            created["topology"]["stages"].as_array().map(Vec::len),
            Some(3)
        );
        assert_eq!(created["topology"]["works"][0]["title"], "公司 A 量化分析");
        assert_eq!(
            created["topology"]["flow_blueprint_ref"],
            "local/flow_blueprint/quant-analysis@1.0.0"
        );
        let loop_edge_count = created["topology"]["edges"]
            .as_array()
            .expect("edges array")
            .iter()
            .filter(|edge| edge["edge_kind"] == "loop")
            .count();
        assert_eq!(loop_edge_count, 1);

        let ev = rx.recv().await.expect("event emitted on work.create");
        assert_eq!(ev.channel, OPERATIONS_DESK_CHANGED_EVENT);
        assert_eq!(ev.payload["project_id"], project_id);

        // topology.get accepts camelCase args and returns the same snapshot shape.
        let topology = execute_operations_desk_domain_command(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskTopologyGet,
            json!({ "projectId": project_id }),
        )
        .await
        .expect("topology.get via adapter");
        assert_eq!(topology["project_id"], project_id);
        assert_eq!(topology["stages"].as_array().map(Vec::len), Some(3));
        assert_eq!(topology["works"].as_array().map(Vec::len), Some(1));
        assert_eq!(
            topology["stages"][0]["status"], "pending",
            "stage status serializes to the locked snake_case values"
        );
        assert_eq!(
            topology["works"][0]["bars"][0]["status"], "queued",
            "work item status serializes to the locked snake_case values"
        );

        // Unknown projects are rejected with a clear error through the adapter.
        let unknown = execute_operations_desk_domain_command(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskWorkCreate,
            json!({
                "projectId": uuid::Uuid::new_v4().to_string(),
                "title": "公司 B"
            }),
        )
        .await;
        assert!(unknown.is_err());

        // Blank titles are rejected before any row is written.
        let blank = execute_operations_desk_domain_command(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskWorkCreate,
            json!({
                "projectId": project_id,
                "title": "  "
            }),
        )
        .await;
        assert!(blank.is_err());
    }

    #[tokio::test]
    async fn adapter_dispatches_cross_project_inbox_list_with_empty_or_filtered_args() {
        let pool = setup_test_pool().await;
        let proj_a = uuid::Uuid::new_v4();
        let proj_b = uuid::Uuid::new_v4();
        sqlx::query("INSERT INTO projects (id, name) VALUES (?, ?)")
            .bind(proj_a)
            .bind("Alpha")
            .execute(&pool)
            .await
            .expect("seed project A");
        sqlx::query("INSERT INTO projects (id, name) VALUES (?, ?)")
            .bind(proj_b)
            .bind("Beta")
            .execute(&pool)
            .await
            .expect("seed project B");

        let service = OperationsDeskService::new(pool);
        let events = HostEventBus::new();
        let review_git = TestReviewGit;
        let review_fence = TestReviewFence;
        let review_delivery = TestReviewDelivery;
        let deps = test_review_deps(&review_git, &review_fence, &review_delivery);

        let item_a = service
            .create_work_item(CreateWorkItemRequest {
                project_id: proj_a.to_string(),
                title: "Alpha 待审批单".to_string(),
                summary: String::new(),
                desk_stage_id: None,
                created_by: None,
                initial_member_ids: Vec::new(),
                auto_activate: true,
            })
            .await
            .expect("create item A");
        service
            .transition_work_item(TransitionWorkItemRequest {
                work_item_id: item_a.id.clone(),
                target_status: WorkItemStatus::PendingApproval,
                approval_note: None,
            })
            .await
            .expect("move A to pending_approval");

        let item_b = service
            .create_work_item(CreateWorkItemRequest {
                project_id: proj_b.to_string(),
                title: "Beta 待归档单".to_string(),
                summary: String::new(),
                desk_stage_id: None,
                created_by: None,
                initial_member_ids: Vec::new(),
                auto_activate: true,
            })
            .await
            .expect("create item B");
        service
            .transition_work_item(TransitionWorkItemRequest {
                work_item_id: item_b.id.clone(),
                target_status: WorkItemStatus::PendingApproval,
                approval_note: None,
            })
            .await
            .expect("move B to pending_approval");
        service
            .transition_work_item(TransitionWorkItemRequest {
                work_item_id: item_b.id.clone(),
                target_status: WorkItemStatus::Completed,
                approval_note: None,
            })
            .await
            .expect("move B to completed");

        let all = execute_operations_desk_domain_command(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskInboxList,
            json!({}),
        )
        .await
        .expect("list cross project inbox");
        assert_eq!(all["pending_approval_count"], 1);
        assert_eq!(all["completed_count"], 1);
        assert_eq!(all["total_count"], 2);
        assert_eq!(all["items"][0]["project_name"], "Alpha");
        assert_eq!(all["items"][1]["project_name"], "Beta");

        let filtered = execute_operations_desk_domain_command(
            &service,
            &deps,
            &events,
            DomainCommand::OpsDeskInboxList,
            json!({
                "project_id": proj_b.to_string(),
                "include_completed": false
            }),
        )
        .await
        .expect("list filtered inbox");
        assert_eq!(filtered["total_count"], 0);
    }
}
