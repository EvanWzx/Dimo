//! Iteration I6: read-only deliverable provenance inspection (shared by
//! `DeliverableReviewWindow` and `Master`'s `ops_inspect_artifact_provenance`
//! MCP tool), deliverable approval gate updates (`ops_desk.artifact.review`),
//! and idempotent Desk `GroupSpace` linking (`ops_desk.stage.ensure_group_space`).

use api_types::{
    ArtifactProvenanceAssignment, ArtifactProvenanceMessage, ArtifactProvenanceView,
    AssignmentClaimState, EnsureStageGroupSpaceResult, ReviewArtifactResult,
    WorkItemArtifactApprovalState, WorkItemArtifactSourceKind, WorkItemArtifactView,
    WorkItemStatus, WriteAccess,
};
use sqlx::{FromRow, SqlitePool};
use uuid::Uuid;

use super::{
    OperationsDeskError, OperationsDeskService, db_err, normalize_non_empty, normalize_project_id,
    now_utc_iso, sanitize_legacy_prompt_preview,
};
use crate::collaboration::parse_space_envelope_str;

const PROVENANCE_MESSAGE_LIMIT: i64 = 25;

/// Request payload for approving or requesting changes on a deliverable artifact.
#[derive(Debug, Clone)]
pub struct ReviewArtifactRequest {
    pub artifact_id: String,
    pub decision: WorkItemArtifactApprovalState,
    pub approval_note: Option<String>,
    /// When true (default), advances a `pending_approval` WorkItem to `completed`
    /// once every deliverable on it is approved, or moves `pending_approval` /
    /// `completed` to `changes_requested` when changes are requested.
    pub transition_work_item: bool,
}

#[derive(FromRow)]
struct ArtifactContextRow {
    artifact_id: String,
    work_item_id: String,
    artifact_desk_stage_id: Option<String>,
    source_kind: String,
    title: String,
    relative_path: String,
    source_member_id: Option<String>,
    source_member_name: Option<String>,
    approval_state: String,
    artifact_created_at: String,
    artifact_updated_at: String,
    project_id: String,
    work_id: Option<String>,
    work_title: Option<String>,
    work_item_desk_stage_id: Option<String>,
    work_item_title: String,
    work_item_status: String,
    work_item_approval_note: Option<String>,
}

#[derive(FromRow)]
struct StageMetaRow {
    id: String,
    stage_key: String,
    name: String,
    group_space_id: Option<String>,
}

#[derive(FromRow)]
struct ProvenanceAssignmentRow {
    id: String,
    member_id: String,
    member_name: Option<String>,
    member_project_id: Option<String>,
    member_write_access: Option<String>,
    agent_session_id: Option<String>,
    agent_task_id: Option<String>,
    write_access: String,
    claim_state: String,
}

#[derive(FromRow)]
struct SpaceMessageRow {
    id: String,
    seq: i64,
    envelope_json: String,
    created_at: String,
}

/// Strictly read-only deliverable provenance lookup (`read_pool` only).
///
/// Enforces project isolation whenever `expected_project_id` is supplied: a
/// cross-project lookup fails closed with `not_found` so artifact existence is
/// never leaked across project boundaries.
pub(super) async fn inspect_artifact_provenance(
    read_pool: &SqlitePool,
    artifact_id: &str,
    expected_project_id: Option<&str>,
) -> Result<ArtifactProvenanceView, OperationsDeskError> {
    let artifact_id = normalize_non_empty(artifact_id, "artifact_id")?;
    let expected_project = match expected_project_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(normalize_project_id(raw)?),
        None => None,
    };

    let row: Option<ArtifactContextRow> = sqlx::query_as(
        "SELECT
            a.id AS artifact_id,
            a.work_item_id AS work_item_id,
            a.desk_stage_id AS artifact_desk_stage_id,
            a.source_kind AS source_kind,
            a.title AS title,
            a.relative_path AS relative_path,
            a.source_member_id AS source_member_id,
            m.name AS source_member_name,
            a.approval_state AS approval_state,
            a.created_at AS artifact_created_at,
            a.updated_at AS artifact_updated_at,
            wi.project_id AS project_id,
            wi.work_id AS work_id,
            w.title AS work_title,
            wi.desk_stage_id AS work_item_desk_stage_id,
            wi.title AS work_item_title,
            wi.status AS work_item_status,
            wi.approval_note AS work_item_approval_note
         FROM work_item_artifacts a
         JOIN work_items wi ON wi.id = a.work_item_id
         LEFT JOIN works w ON w.id = wi.work_id
         LEFT JOIN collaboration_members m ON m.id = a.source_member_id
         WHERE a.id = ?
         LIMIT 1",
    )
    .bind(&artifact_id)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?;

    let row = row.ok_or_else(|| {
        OperationsDeskError::not_found(format!("artifact '{artifact_id}' not found"))
    })?;

    let canonical_project_id = normalize_project_id(&row.project_id)?;
    if let Some(expected) = expected_project.as_deref()
        && expected != canonical_project_id
    {
        return Err(OperationsDeskError::not_found(format!(
            "artifact '{artifact_id}' not found"
        )));
    }

    let effective_stage_id = row
        .artifact_desk_stage_id
        .clone()
        .or_else(|| row.work_item_desk_stage_id.clone());

    let stage_meta: Option<StageMetaRow> = if let Some(stage_id) = effective_stage_id.as_deref() {
        sqlx::query_as(
            "SELECT id, stage_key, name, group_space_id
             FROM desk_stages
             WHERE id = ? AND project_id = ?
             LIMIT 1",
        )
        .bind(stage_id)
        .bind(&canonical_project_id)
        .fetch_optional(read_pool)
        .await
        .map_err(db_err)?
    } else {
        None
    };

    let group_space_id = stage_meta
        .as_ref()
        .and_then(|s| s.group_space_id.clone())
        .filter(|id| !id.trim().is_empty());

    let group_space_messages = if let Some(space_id) = group_space_id.as_deref() {
        let mut msg_rows: Vec<SpaceMessageRow> = sqlx::query_as(
            "SELECT id, seq, envelope_json, created_at
             FROM collaboration_space_messages
             WHERE space_id = ?
             ORDER BY seq DESC
             LIMIT ?",
        )
        .bind(space_id)
        .bind(PROVENANCE_MESSAGE_LIMIT)
        .fetch_all(read_pool)
        .await
        .map_err(db_err)?;
        msg_rows.reverse();
        msg_rows
            .into_iter()
            .filter_map(|msg| {
                let parsed = parse_space_envelope_str(&msg.envelope_json);
                let content = sanitize_legacy_prompt_preview(Some(&parsed.content))?;
                let sender_name = if parsed.sender.trim().is_empty() {
                    "unknown".to_string()
                } else {
                    parsed.sender
                };
                Some(ArtifactProvenanceMessage {
                    id: msg.id,
                    seq: msg.seq,
                    sender_name,
                    content,
                    created_at: msg.created_at,
                })
            })
            .collect()
    } else {
        Vec::new()
    };

    let assignment_rows: Vec<ProvenanceAssignmentRow> = sqlx::query_as(
        "SELECT
            a.id,
            a.member_id,
            m.name AS member_name,
            m.project_id AS member_project_id,
            m.write_access AS member_write_access,
            a.agent_session_id,
            a.agent_task_id,
            a.write_access,
            a.claim_state
         FROM work_item_assignments a
         LEFT JOIN collaboration_members m ON m.id = a.member_id
         WHERE a.work_item_id = ?
         ORDER BY a.created_at ASC",
    )
    .bind(&row.work_item_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let assignments = assignment_rows
        .into_iter()
        .filter(|item| {
            let Some(raw) = item
                .member_project_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                return true;
            };
            normalize_project_id(raw).ok().as_deref() == Some(canonical_project_id.as_str())
        })
        .map(|item| {
            let assignment_access =
                WriteAccess::parse(&item.write_access).unwrap_or(WriteAccess::ReadOnly);
            let member_locked = match item.member_write_access.as_deref() {
                Some(raw) => {
                    WriteAccess::parse(raw).unwrap_or(WriteAccess::ReadOnly)
                        == WriteAccess::ReadOnly
                }
                None => true,
            };
            let effective_access = if member_locked {
                WriteAccess::ReadOnly
            } else {
                assignment_access
            };
            ArtifactProvenanceAssignment {
                assignment_id: item.id,
                member_id: item.member_id,
                member_name: item.member_name,
                agent_session_id: item.agent_session_id,
                agent_task_id: item.agent_task_id,
                write_access: effective_access,
                claim_state: AssignmentClaimState::parse(&item.claim_state)
                    .unwrap_or(AssignmentClaimState::Claimed),
            }
        })
        .collect();

    let linked_talk_ids: Vec<String> = if let Some(work_id) = row.work_id.as_deref() {
        sqlx::query_scalar(
            "SELECT talk_id
             FROM talk_work_links
             WHERE project_id = ? AND work_id = ?
             ORDER BY created_at ASC",
        )
        .bind(&canonical_project_id)
        .bind(work_id)
        .fetch_all(read_pool)
        .await
        .map_err(db_err)?
    } else {
        Vec::new()
    };

    let artifact = WorkItemArtifactView {
        id: row.artifact_id,
        work_item_id: row.work_item_id.clone(),
        desk_stage_id: row.artifact_desk_stage_id,
        source_kind: WorkItemArtifactSourceKind::parse(&row.source_kind)
            .unwrap_or(WorkItemArtifactSourceKind::Artifact),
        title: row.title,
        relative_path: row.relative_path,
        source_member_id: row.source_member_id,
        source_member_name: row.source_member_name,
        approval_state: WorkItemArtifactApprovalState::parse(&row.approval_state)
            .unwrap_or(WorkItemArtifactApprovalState::Pending),
        created_at: row.artifact_created_at,
        updated_at: row.artifact_updated_at,
    };

    Ok(ArtifactProvenanceView {
        artifact,
        project_id: canonical_project_id,
        work_id: row.work_id,
        work_title: row.work_title,
        work_item_id: row.work_item_id,
        work_item_title: row.work_item_title,
        work_item_status: WorkItemStatus::parse(&row.work_item_status)
            .unwrap_or(WorkItemStatus::Queued),
        work_item_approval_note: row.work_item_approval_note,
        desk_stage_id: stage_meta.as_ref().map(|s| s.id.clone()).or(effective_stage_id),
        desk_stage_key: stage_meta.as_ref().map(|s| s.stage_key.clone()),
        desk_stage_name: stage_meta.as_ref().map(|s| s.name.clone()),
        group_space_id,
        group_space_messages,
        assignments,
        linked_talk_ids,
    })
}

/// Updates a deliverable's `approval_state` (`approved` | `changes_requested`)
/// and optionally advances the owning `WorkItem` according to state-machine rules.
pub(super) async fn review_artifact(
    service: &OperationsDeskService,
    write_pool: &SqlitePool,
    req: ReviewArtifactRequest,
) -> Result<ReviewArtifactResult, OperationsDeskError> {
    let artifact_id = normalize_non_empty(&req.artifact_id, "artifact_id")?;
    if !matches!(
        req.decision,
        WorkItemArtifactApprovalState::Approved | WorkItemArtifactApprovalState::ChangesRequested
    ) {
        return Err(OperationsDeskError::invalid_argument(
            "decision must be 'approved' or 'changes_requested'",
        ));
    }
    let note = req
        .approval_note
        .map(|raw| raw.trim().to_string())
        .filter(|s| !s.is_empty());

    let now = now_utc_iso();
    let mut tx = write_pool.begin().await.map_err(db_err)?;

    let found: Option<(String, String)> = sqlx::query_as(
        "SELECT a.work_item_id, wi.status
         FROM work_item_artifacts a
         JOIN work_items wi ON wi.id = a.work_item_id
         WHERE a.id = ?
         LIMIT 1",
    )
    .bind(&artifact_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?;

    let (work_item_id, current_status_raw) = found.ok_or_else(|| {
        OperationsDeskError::not_found(format!("artifact '{artifact_id}' not found"))
    })?;
    let current_status =
        WorkItemStatus::parse(&current_status_raw).unwrap_or(WorkItemStatus::Queued);
    if current_status == WorkItemStatus::Archived {
        return Err(OperationsDeskError::invalid_argument(format!(
            "work item '{work_item_id}' is archived; restore it before reviewing deliverables"
        )));
    }

    sqlx::query(
        "UPDATE work_item_artifacts
         SET approval_state = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(req.decision.as_str())
    .bind(&now)
    .bind(&artifact_id)
    .execute(&mut *tx)
    .await
    .map_err(db_err)?;

    if req.transition_work_item {
        match req.decision {
            WorkItemArtifactApprovalState::Approved => {
                if current_status == WorkItemStatus::PendingApproval {
                    let remaining_unapproved: i64 = sqlx::query_scalar(
                        "SELECT COUNT(*)
                         FROM work_item_artifacts
                         WHERE work_item_id = ? AND approval_state != 'approved'",
                    )
                    .bind(&work_item_id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(db_err)?;
                    if remaining_unapproved == 0 {
                        sqlx::query(
                            "UPDATE work_items
                             SET status = 'completed',
                                 approval_note = COALESCE(?, approval_note),
                                 completed_at = COALESCE(completed_at, ?),
                                 updated_at = ?
                             WHERE id = ?",
                        )
                        .bind(&note)
                        .bind(&now)
                        .bind(&now)
                        .bind(&work_item_id)
                        .execute(&mut *tx)
                        .await
                        .map_err(db_err)?;
                    } else if note.is_some() {
                        sqlx::query(
                            "UPDATE work_items SET approval_note = ?, updated_at = ? WHERE id = ?",
                        )
                        .bind(&note)
                        .bind(&now)
                        .bind(&work_item_id)
                        .execute(&mut *tx)
                        .await
                        .map_err(db_err)?;
                    }
                } else if note.is_some() {
                    sqlx::query(
                        "UPDATE work_items SET approval_note = ?, updated_at = ? WHERE id = ?",
                    )
                    .bind(&note)
                    .bind(&now)
                    .bind(&work_item_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(db_err)?;
                }
            }
            WorkItemArtifactApprovalState::ChangesRequested => {
                if matches!(
                    current_status,
                    WorkItemStatus::PendingApproval | WorkItemStatus::Completed
                ) {
                    sqlx::query(
                        "UPDATE work_items
                         SET status = 'changes_requested',
                             approval_note = COALESCE(?, approval_note),
                             updated_at = ?
                         WHERE id = ?",
                    )
                    .bind(&note)
                    .bind(&now)
                    .bind(&work_item_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(db_err)?;
                } else if note.is_some() {
                    sqlx::query(
                        "UPDATE work_items SET approval_note = ?, updated_at = ? WHERE id = ?",
                    )
                    .bind(&note)
                    .bind(&now)
                    .bind(&work_item_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(db_err)?;
                }
            }
            WorkItemArtifactApprovalState::Pending => {}
        }
    }

    tx.commit().await.map_err(db_err)?;

    let work_item = service.get_work_item(&work_item_id).await?;
    let artifact = work_item
        .artifacts
        .iter()
        .find(|item| item.id == artifact_id)
        .cloned()
        .ok_or_else(|| {
            OperationsDeskError::not_found(format!("artifact '{artifact_id}' not found"))
        })?;

    Ok(ReviewArtifactResult {
        artifact,
        work_item,
    })
}

/// Idempotently ensures a `DeskStage` is bound to a real `collaboration_spaces`
/// group space so clicking a Desk node in `Offices` opens a working group chat.
pub(super) async fn ensure_stage_group_space(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    project_id: &str,
    stage_key: &str,
) -> Result<EnsureStageGroupSpaceResult, OperationsDeskError> {
    let project_id = normalize_project_id(project_id)?;
    let stage_key = normalize_non_empty(stage_key, "stage_key")?;
    let project_uuid = Uuid::parse_str(&project_id)
        .map_err(|_| OperationsDeskError::not_found(format!("project '{project_id}' not found")))?;

    let project_state: Option<(bool, Option<String>)> =
        sqlx::query_as("SELECT hidden, archived_at FROM projects WHERE id = ? LIMIT 1")
            .bind(project_uuid)
            .fetch_optional(read_pool)
            .await
            .map_err(db_err)?;
    match project_state {
        None | Some((true, _)) => {
            return Err(OperationsDeskError::not_found(format!(
                "project '{project_id}' not found"
            )));
        }
        Some((false, Some(_))) => {
            return Err(OperationsDeskError::conflict(format!(
                "project '{project_id}' is archived; restore it before opening Desk group chat"
            )));
        }
        Some((false, None)) => {}
    }

    let stage: Option<StageMetaRow> = sqlx::query_as(
        "SELECT id, stage_key, name, group_space_id
         FROM desk_stages
         WHERE project_id = ? AND stage_key = ?
         LIMIT 1",
    )
    .bind(&project_id)
    .bind(&stage_key)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?;

    let stage = stage.ok_or_else(|| {
        OperationsDeskError::not_found(format!(
            "desk stage '{stage_key}' not found in project '{project_id}'"
        ))
    })?;

    if let Some(existing_space_id) = stage
        .group_space_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let existing_name: Option<String> =
            sqlx::query_scalar("SELECT name FROM collaboration_spaces WHERE id = ? LIMIT 1")
                .bind(existing_space_id)
                .fetch_optional(read_pool)
                .await
                .map_err(db_err)?;
        if let Some(space_name) = existing_name {
            return Ok(EnsureStageGroupSpaceResult {
                stage_id: stage.id,
                stage_key: stage.stage_key,
                group_space_id: existing_space_id.to_string(),
                space_name,
            });
        }
    }

    // Resolve an active workspace belonging to this project to host the GroupSpace.
    let workspace_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT w.id
         FROM workspaces w
         LEFT JOIN tasks t ON t.id = w.task_id
         WHERE w.project_id = ? OR t.project_id = ?
         ORDER BY w.updated_at DESC
         LIMIT 1",
    )
    .bind(project_uuid)
    .bind(project_uuid)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?;

    let workspace_id = workspace_id.ok_or_else(|| {
        OperationsDeskError::conflict(
            "该业务项目尚未初始化执行工作区，请先在工作区打开该项目一次后再开启 Desk 群聊",
        )
    })?;

    let space = crate::collaboration::create_workspace_space(
        write_pool,
        workspace_id,
        &stage.name,
        Uuid::new_v4(),
    )
    .await
    .map_err(|err| OperationsDeskError::internal(format!("create Desk group space: {}", err.message)))?;

    let now = now_utc_iso();
    // Compare-and-swap style update: if a concurrent request linked a space first, prefer it.
    let mut tx = write_pool.begin().await.map_err(db_err)?;
    let current_linked: Option<String> = sqlx::query_scalar::<_, Option<String>>(
        "SELECT group_space_id FROM desk_stages WHERE id = ? LIMIT 1",
    )
    .bind(&stage.id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?
    .flatten()
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty());

    if let Some(winner_id) = current_linked {
        let winner_name: Option<String> =
            sqlx::query_scalar("SELECT name FROM collaboration_spaces WHERE id = ? LIMIT 1")
                .bind(&winner_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db_err)?;
        if let Some(space_name) = winner_name {
            tx.commit().await.map_err(db_err)?;
            return Ok(EnsureStageGroupSpaceResult {
                stage_id: stage.id,
                stage_key: stage.stage_key,
                group_space_id: winner_id,
                space_name,
            });
        }
    }

    sqlx::query("UPDATE desk_stages SET group_space_id = ?, updated_at = ? WHERE id = ?")
        .bind(&space.space_id)
        .bind(&now)
        .bind(&stage.id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;

    Ok(EnsureStageGroupSpaceResult {
        stage_id: stage.id,
        stage_key: stage.stage_key,
        group_space_id: space.space_id,
        space_name: space.name,
    })
}

#[cfg(test)]
mod tests {
    use api_types::{WorkItemArtifactApprovalState, WorkItemArtifactSourceKind, WorkItemStatus};
    use serde_json::json;
    use sqlx::SqlitePool;
    use uuid::Uuid;

    use super::*;
    use crate::operations_desk::{
        AddWorkItemArtifactRequest, AssignWorkItemBotRequest, CreateWorkRequest,
        TransitionWorkItemRequest,
    };

    async fn setup_pool() -> SqlitePool {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::migrate!("../db/migrations")
            .run(&pool)
            .await
            .unwrap();
        pool
    }

    async fn seed_project_with_workspace(pool: &SqlitePool, name: &str) -> (Uuid, Uuid) {
        let project_id = Uuid::new_v4();
        let task_id = Uuid::new_v4();
        let workspace_id = Uuid::new_v4();
        sqlx::query("INSERT INTO projects (id, name) VALUES (?, ?)")
            .bind(project_id)
            .bind(name)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO tasks (id, project_id, title) VALUES (?, ?, 'workspace-seed')")
            .bind(task_id)
            .bind(project_id)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO workspaces (id, task_id, project_id, branch)
             VALUES (?, ?, ?, 'main')",
        )
        .bind(workspace_id)
        .bind(task_id)
        .bind(project_id)
        .execute(pool)
        .await
        .unwrap();
        (project_id, workspace_id)
    }

    async fn seed_member(pool: &SqlitePool, member_id: &str, name: &str, project_id: &str) {
        let now = now_utc_iso();
        sqlx::query(
            "INSERT INTO collaboration_members (
                id, name, role_id, agent, model, project_id, department, write_access, created_at
             ) VALUES (?, ?, 'researcher', 'codex', NULL, ?, 'research', 'read_only', ?)",
        )
        .bind(member_id)
        .bind(name)
        .bind(project_id)
        .bind(&now)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn provenance_enforces_project_isolation_and_returns_desk_chat_and_bot_traces() {
        let pool = setup_pool().await;
        let service = OperationsDeskService::new(pool.clone());
        let (project_a, _) = seed_project_with_workspace(&pool, "quant-a").await;
        let (project_b, _) = seed_project_with_workspace(&pool, "quant-b").await;
        let proj_a_str = project_a.to_string();
        let proj_b_str = project_b.to_string();

        let created = service
            .create_work(CreateWorkRequest {
                project_id: proj_a_str.clone(),
                title: "公司 A 量化分析".to_string(),
                flow_blueprint_ref: None,
            })
            .await
            .unwrap();

        let stage = &created.topology.stages[0];
        let work_item_id = created.topology.works[0].bars[0].work_item_id.clone();

        // Ensure Desk GroupSpace and seed a real message + private bootstrap message (must be stripped).
        let ensured = service
            .ensure_stage_group_space(&proj_a_str, &stage.stage_key)
            .await
            .unwrap();
        let ensured_again = service
            .ensure_stage_group_space(&proj_a_str, &stage.stage_key)
            .await
            .unwrap();
        assert_eq!(ensured.group_space_id, ensured_again.group_space_id);

        let now = now_utc_iso();
        sqlx::query(
            "INSERT INTO collaboration_space_messages (id, space_id, seq, envelope_json, created_at)
             VALUES (?, ?, 10, ?, ?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&ensured.group_space_id)
        .bind(
            json!({
                "sender": "宏观分析师",
                "content": "已完成三季度通胀与利率曲线交叉验证，结论写入数据文件夹。"
            })
            .to_string(),
        )
        .bind(&now)
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO collaboration_space_messages (id, space_id, seq, envelope_json, created_at)
             VALUES (?, ?, 11, ?, ?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&ensured.group_space_id)
        .bind(
            json!({
                "sender": "system",
                "content": "<dimo-private-bootstrap>internal</dimo-private-bootstrap>"
            })
            .to_string(),
        )
        .bind(&now)
        .execute(&pool)
        .await
        .unwrap();

        // Seed Bot assignment with agent_session_id + agent_task_id and a talk_work_link.
        seed_member(&pool, "bot-macro", "宏观分析师", &proj_a_str).await;
        service
            .assign_bot(AssignWorkItemBotRequest {
                work_item_id: work_item_id.clone(),
                member_id: "bot-macro".to_string(),
                agent_session_id: Some("sess-agent-01".to_string()),
                agent_task_id: Some("task-agent-01".to_string()),
                workspace_id: None,
                override_skills: vec![],
                override_mcps: vec![],
                write_access: None,
                auto_activate: true,
            })
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO talk_work_links (id, project_id, talk_id, work_id, created_at)
             VALUES (?, ?, 'talk-boss-1', ?, ?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&proj_a_str)
        .bind(&created.work_id)
        .bind(&now)
        .execute(&pool)
        .await
        .unwrap();

        let item = service
            .add_artifact(AddWorkItemArtifactRequest {
                work_item_id: work_item_id.clone(),
                desk_stage_id: Some(stage.id.clone()),
                source_kind: WorkItemArtifactSourceKind::Artifact,
                title: "宏观与利率交叉验证报告".to_string(),
                relative_path: "reports/company-a/macro.md".to_string(),
                source_member_id: Some("bot-macro".to_string()),
            })
            .await
            .unwrap();
        let artifact_id = item.artifacts[0].id.clone();

        // Correct project returns complete provenance.
        let provenance = service
            .inspect_artifact_provenance(&artifact_id, Some(&proj_a_str))
            .await
            .unwrap();
        assert_eq!(provenance.project_id, proj_a_str);
        assert_eq!(provenance.work_id.as_deref(), Some(created.work_id.as_str()));
        assert_eq!(provenance.work_title.as_deref(), Some("公司 A 量化分析"));
        assert_eq!(provenance.desk_stage_key.as_deref(), Some(stage.stage_key.as_str()));
        assert_eq!(
            provenance.group_space_id.as_deref(),
            Some(ensured.group_space_id.as_str())
        );
        assert!(
            provenance
                .group_space_messages
                .iter()
                .any(|m| m.sender_name == "宏观分析师" && m.content.contains("利率曲线交叉验证"))
        );
        assert!(
            provenance
                .group_space_messages
                .iter()
                .all(|m| !m.content.contains("dimo-private-bootstrap"))
        );
        assert_eq!(provenance.assignments.len(), 1);
        assert_eq!(
            provenance.assignments[0].agent_session_id.as_deref(),
            Some("sess-agent-01")
        );
        assert_eq!(
            provenance.assignments[0].agent_task_id.as_deref(),
            Some("task-agent-01")
        );
        assert_eq!(provenance.linked_talk_ids, vec!["talk-boss-1".to_string()]);

        // Cross-project lookup MUST fail closed with not_found.
        let err = service
            .inspect_artifact_provenance(&artifact_id, Some(&proj_b_str))
            .await
            .unwrap_err();
        assert_eq!(err.code, "not_found");
    }

    #[tokio::test]
    async fn review_artifact_updates_approval_state_and_transitions_work_item() {
        let pool = setup_pool().await;
        let service = OperationsDeskService::new(pool.clone());
        let (project_a, _) = seed_project_with_workspace(&pool, "quant-review").await;
        let proj_a_str = project_a.to_string();

        let created = service
            .create_work(CreateWorkRequest {
                project_id: proj_a_str.clone(),
                title: "公司 B 量化分析".to_string(),
                flow_blueprint_ref: None,
            })
            .await
            .unwrap();
        let stage = &created.topology.stages[0];
        let work_item_id = created.topology.works[0].bars[0].work_item_id.clone();

        // Move work item queued -> active -> pending_approval
        service
            .transition_work_item(TransitionWorkItemRequest {
                work_item_id: work_item_id.clone(),
                target_status: WorkItemStatus::Active,
                approval_note: None,
            })
            .await
            .unwrap();
        let item = service
            .add_artifact(AddWorkItemArtifactRequest {
                work_item_id: work_item_id.clone(),
                desk_stage_id: Some(stage.id.clone()),
                source_kind: WorkItemArtifactSourceKind::Artifact,
                title: "买卖仓位建议".to_string(),
                relative_path: "reports/company-b/position.md".to_string(),
                source_member_id: None,
            })
            .await
            .unwrap();
        let artifact_id = item.artifacts[0].id.clone();

        service
            .transition_work_item(TransitionWorkItemRequest {
                work_item_id: work_item_id.clone(),
                target_status: WorkItemStatus::PendingApproval,
                approval_note: None,
            })
            .await
            .unwrap();

        // 1. Request changes -> artifact becomes changes_requested and work item becomes changes_requested.
        let rejected = service
            .review_artifact(ReviewArtifactRequest {
                artifact_id: artifact_id.clone(),
                decision: WorkItemArtifactApprovalState::ChangesRequested,
                approval_note: Some("请补充最大回撤压力测试".to_string()),
                transition_work_item: true,
            })
            .await
            .unwrap();
        assert_eq!(
            rejected.artifact.approval_state,
            WorkItemArtifactApprovalState::ChangesRequested
        );
        assert_eq!(rejected.work_item.status, WorkItemStatus::ChangesRequested);
        assert_eq!(
            rejected.work_item.approval_note.as_deref(),
            Some("请补充最大回撤压力测试")
        );

        // 2. Re-submit to pending_approval and Approve -> artifact approved & work item completed.
        service
            .transition_work_item(TransitionWorkItemRequest {
                work_item_id: work_item_id.clone(),
                target_status: WorkItemStatus::PendingApproval,
                approval_note: None,
            })
            .await
            .unwrap();
        let approved = service
            .review_artifact(ReviewArtifactRequest {
                artifact_id: artifact_id.clone(),
                decision: WorkItemArtifactApprovalState::Approved,
                approval_note: Some("压力测试充分，批准放行".to_string()),
                transition_work_item: true,
            })
            .await
            .unwrap();
        assert_eq!(
            approved.artifact.approval_state,
            WorkItemArtifactApprovalState::Approved
        );
        assert_eq!(approved.work_item.status, WorkItemStatus::Completed);
    }
}
