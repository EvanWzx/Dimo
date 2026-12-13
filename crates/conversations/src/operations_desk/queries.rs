//! Read/projection queries for `OperationsDesk` (`WorkItem`, multi-`Bot`
//! assignments, `Artifact` rollups, and legacy `SessionStatus` compatibility).

use std::collections::{BTreeMap, HashMap, HashSet};

use api_types::{
    AssignmentClaimState, Department, OperationsDeskBotSummary, OperationsDeskInboxItem,
    OperationsDeskInboxResponse, OperationsDeskSnapshot, WorkItemArtifactApprovalState,
    WorkItemArtifactSourceKind, WorkItemArtifactSummary, WorkItemArtifactView,
    WorkItemAssignmentView, WorkItemStatus, WorkItemView, WriteAccess,
};
use sqlx::{FromRow, SqlitePool};
use uuid::Uuid;

use super::{
    LEGACY_SESSION_WORK_ITEM_PREFIX, OperationsDeskError, db_err, legacy_display_summary,
    legacy_display_title, normalize_non_empty, normalize_project_id,
    parse_legacy_session_work_item_id,
};

#[derive(FromRow)]
struct WorkItemRow {
    id: String,
    project_id: String,
    desk_stage_id: Option<String>,
    title: String,
    summary: String,
    status: String,
    legacy_session_id: Option<String>,
    approval_note: Option<String>,
    created_by: String,
    created_at: String,
    updated_at: String,
}

#[derive(FromRow)]
struct WorkItemAssignmentRow {
    id: String,
    work_item_id: String,
    member_id: String,
    member_name: Option<String>,
    member_avatar: Option<String>,
    member_department: Option<String>,
    member_project_id: Option<String>,
    member_write_access: Option<String>,
    agent_session_id: Option<String>,
    agent_task_id: Option<String>,
    workspace_id: Option<String>,
    override_skills_json: String,
    override_mcps_json: String,
    write_access: String,
    claim_state: String,
    created_at: String,
    updated_at: String,
}

#[derive(FromRow)]
struct WorkItemArtifactRow {
    id: String,
    work_item_id: String,
    desk_stage_id: Option<String>,
    source_kind: String,
    title: String,
    relative_path: String,
    source_member_id: Option<String>,
    source_member_name: Option<String>,
    approval_state: String,
    created_at: String,
    updated_at: String,
}

#[derive(FromRow)]
struct LegacySessionProjectionRow {
    id: Uuid,
    session_name: Option<String>,
    task_title: Option<String>,
    initial_prompt: Option<String>,
    task_description: Option<String>,
    status: String,
    created_at: String,
    updated_at: String,
}

#[derive(FromRow)]
struct MemberBotRow {
    id: String,
    name: String,
    avatar: Option<String>,
    role_id: Option<String>,
    department: String,
    write_access: String,
}

fn parse_json_string_vec(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn status_display_rank(status: WorkItemStatus) -> u8 {
    match status {
        WorkItemStatus::PendingApproval => 0,
        WorkItemStatus::ChangesRequested => 1,
        WorkItemStatus::Active => 2,
        WorkItemStatus::Queued => 3,
        WorkItemStatus::Completed => 4,
        WorkItemStatus::Archived => 5,
    }
}

pub(super) fn summarize_artifacts(artifacts: &[WorkItemArtifactView]) -> WorkItemArtifactSummary {
    let mut summary = WorkItemArtifactSummary::default();
    for item in artifacts {
        summary.total_count += 1;
        match item.source_kind {
            WorkItemArtifactSourceKind::Artifact => summary.artifact_count += 1,
            WorkItemArtifactSourceKind::Collection => summary.collection_count += 1,
            WorkItemArtifactSourceKind::Diff => summary.diff_count += 1,
            WorkItemArtifactSourceKind::File => summary.file_count += 1,
        }
        match item.approval_state {
            WorkItemArtifactApprovalState::Pending => summary.pending_count += 1,
            WorkItemArtifactApprovalState::Approved => summary.approved_count += 1,
            WorkItemArtifactApprovalState::ChangesRequested => {}
        }
    }
    summary
}

fn assignment_matches_project(row: &WorkItemAssignmentRow, work_item_project_id: &str) -> bool {
    let Some(member_project) = row
        .member_project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return true;
    };
    let canonical_member = normalize_project_id(member_project).ok();
    let canonical_item = normalize_project_id(work_item_project_id).ok();
    canonical_member == canonical_item
}

fn row_into_assignment_view(row: WorkItemAssignmentRow) -> WorkItemAssignmentView {
    // Fail closed to read_only if persisted assignment OR live member row is locked read_only,
    // missing (deleted member), or contains an unrecognized write_access value.
    let assignment_write_access =
        WriteAccess::parse(&row.write_access).unwrap_or(WriteAccess::ReadOnly);
    let member_locked_read_only = match row.member_write_access.as_deref() {
        Some(raw) => {
            WriteAccess::parse(raw).unwrap_or(WriteAccess::ReadOnly) == WriteAccess::ReadOnly
        }
        None => true,
    };
    let effective_write_access = if member_locked_read_only {
        WriteAccess::ReadOnly
    } else {
        assignment_write_access
    };

    WorkItemAssignmentView {
        id: row.id,
        work_item_id: row.work_item_id,
        member_avatar: row.member_avatar,
        member_name: row.member_name.unwrap_or_else(|| row.member_id.clone()),
        member_id: row.member_id,
        department: row
            .member_department
            .as_deref()
            .and_then(Department::parse)
            .unwrap_or(Department::Custom),
        agent_session_id: row.agent_session_id,
        agent_task_id: row.agent_task_id,
        workspace_id: row.workspace_id,
        override_skills: parse_json_string_vec(&row.override_skills_json),
        override_mcps: parse_json_string_vec(&row.override_mcps_json),
        write_access: effective_write_access,
        claim_state: AssignmentClaimState::parse(&row.claim_state)
            .unwrap_or(AssignmentClaimState::Claimed),
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

fn row_into_artifact_view(row: WorkItemArtifactRow) -> WorkItemArtifactView {
    WorkItemArtifactView {
        id: row.id,
        work_item_id: row.work_item_id,
        desk_stage_id: row.desk_stage_id,
        source_kind: WorkItemArtifactSourceKind::parse(&row.source_kind)
            .unwrap_or(WorkItemArtifactSourceKind::Artifact),
        title: row.title,
        relative_path: row.relative_path,
        source_member_id: row.source_member_id,
        source_member_name: row.source_member_name,
        approval_state: WorkItemArtifactApprovalState::parse(&row.approval_state)
            .unwrap_or(WorkItemArtifactApprovalState::Pending),
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

fn normalize_sort_timestamp(raw: &str) -> std::borrow::Cow<'_, str> {
    // SQLite `datetime('now', 'subsec')` uses a space separator (`YYYY-MM-DD HH:MM:SS`),
    // while native rows use RFC3339 (`YYYY-MM-DDTHH:MM:SS.sssZ`). Normalize index 10 so
    // same-day legacy sessions sort accurately beside native RFC3339 rows.
    let bytes = raw.as_bytes();
    if bytes.len() >= 19 && bytes[4] == b'-' && bytes[7] == b'-' && bytes[10] == b' ' {
        let mut owned = raw.to_string();
        owned.replace_range(10..11, "T");
        return std::borrow::Cow::Owned(owned);
    }
    std::borrow::Cow::Borrowed(raw)
}

fn sort_work_items(items: &mut [WorkItemView]) {
    items.sort_by(|a, b| {
        status_display_rank(a.status)
            .cmp(&status_display_rank(b.status))
            .then_with(|| {
                normalize_sort_timestamp(&b.updated_at)
                    .cmp(&normalize_sort_timestamp(&a.updated_at))
            })
            .then_with(|| {
                normalize_sort_timestamp(&a.created_at)
                    .cmp(&normalize_sort_timestamp(&b.created_at))
            })
            .then_with(|| a.id.cmp(&b.id))
    });
}

pub(super) async fn load_snapshot(
    read_pool: &SqlitePool,
    project_id: &str,
    include_archived: bool,
) -> Result<OperationsDeskSnapshot, OperationsDeskError> {
    let canonical_project_id = normalize_project_id(project_id)?;
    let items = load_project_work_items(read_pool, &canonical_project_id, include_archived).await?;
    let available_bots = load_available_bots(read_pool, &canonical_project_id).await?;

    let pending_approval_count = items
        .iter()
        .filter(|item| item.status == WorkItemStatus::PendingApproval)
        .count() as u32;
    let legacy_session_count = items.iter().filter(|item| item.is_legacy_projected).count() as u32;

    Ok(OperationsDeskSnapshot {
        project_id: canonical_project_id,
        total_count: items.len() as u32,
        pending_approval_count,
        legacy_session_count,
        items,
        available_bots,
    })
}

pub(super) async fn load_single_work_item(
    read_pool: &SqlitePool,
    id: &str,
) -> Result<WorkItemView, OperationsDeskError> {
    let id = normalize_non_empty(id, "id")?;
    if let Some(legacy_uuid) = parse_legacy_session_work_item_id(&id)? {
        if let Some(existing_id) = sqlx::query_scalar::<_, String>(
            "SELECT id FROM work_items WHERE legacy_session_id = ? LIMIT 1",
        )
        .bind(&legacy_uuid)
        .fetch_optional(read_pool)
        .await
        .map_err(db_err)?
        {
            return load_persisted_work_item(read_pool, &existing_id).await;
        }
        return load_virtual_legacy_session(read_pool, &legacy_uuid).await;
    }
    load_persisted_work_item(read_pool, &id).await
}

pub(super) async fn load_project_work_items(
    read_pool: &SqlitePool,
    project_id: &str,
    include_archived: bool,
) -> Result<Vec<WorkItemView>, OperationsDeskError> {
    load_project_work_items_filtered(read_pool, project_id, include_archived, None).await
}

async fn load_project_work_items_filtered(
    read_pool: &SqlitePool,
    project_id: &str,
    include_archived: bool,
    inbox_include_completed: Option<bool>,
) -> Result<Vec<WorkItemView>, OperationsDeskError> {
    let rows: Vec<WorkItemRow> = if let Some(include_completed) = inbox_include_completed {
        sqlx::query_as(
            "SELECT id, project_id, desk_stage_id, title, summary, status,
                    legacy_session_id, approval_note, created_by, created_at, updated_at
             FROM work_items
             WHERE project_id = ?
               AND (status IN ('pending_approval', 'changes_requested') OR (? = 1 AND status = 'completed'))
             ORDER BY updated_at DESC",
        )
        .bind(project_id)
        .bind(i32::from(include_completed))
        .fetch_all(read_pool)
        .await
        .map_err(db_err)?
    } else if include_archived {
        sqlx::query_as(
            "SELECT id, project_id, desk_stage_id, title, summary, status,
                    legacy_session_id, approval_note, created_by, created_at, updated_at
             FROM work_items
             WHERE project_id = ?
             ORDER BY updated_at DESC",
        )
        .bind(project_id)
        .fetch_all(read_pool)
        .await
        .map_err(db_err)?
    } else {
        sqlx::query_as(
            "SELECT id, project_id, desk_stage_id, title, summary, status,
                    legacy_session_id, approval_note, created_by, created_at, updated_at
             FROM work_items
             WHERE project_id = ? AND status != 'archived'
             ORDER BY updated_at DESC",
        )
        .bind(project_id)
        .fetch_all(read_pool)
        .await
        .map_err(db_err)?
    };

    let mut assignments_by_item = load_project_assignments(read_pool, project_id).await?;
    let mut artifacts_by_item = load_project_artifacts(read_pool, project_id).await?;

    let all_claimed: Vec<String> = sqlx::query_scalar(
        "SELECT legacy_session_id FROM work_items
         WHERE legacy_session_id IS NOT NULL",
    )
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;
    let claimed_legacy_ids: HashSet<String> = all_claimed.into_iter().collect();

    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        let assignments = assignments_by_item.remove(&row.id).unwrap_or_default();
        let artifacts = artifacts_by_item.remove(&row.id).unwrap_or_default();
        let artifact_summary = summarize_artifacts(&artifacts);
        let status = WorkItemStatus::parse(&row.status).ok_or_else(|| {
            OperationsDeskError::internal(format!(
                "unrecognized work_item status '{}' on work_item '{}'",
                row.status, row.id
            ))
        })?;
        items.push(WorkItemView {
            id: row.id,
            project_id: row.project_id,
            desk_stage_id: row.desk_stage_id,
            title: row.title,
            summary: row.summary,
            status,
            legacy_session_id: row.legacy_session_id,
            is_legacy_projected: false,
            approval_note: row.approval_note,
            created_by: row.created_by,
            created_at: row.created_at,
            updated_at: row.updated_at,
            assignments,
            artifact_summary,
            artifacts,
        });
    }

    if let Ok(project_uuid) = Uuid::parse_str(project_id) {
        let legacy_rows: Vec<LegacySessionProjectionRow> =
            if inbox_include_completed.is_some() {
                // Inbox projection (I8): legacy `done` sessions no longer enter the
                // archive group — it lists materialized `work_items` rows only.
                sqlx::query_as(
                    "SELECT DISTINCT
                    s.id AS id,
                    s.name AS session_name,
                    t.title AS task_title,
                    s.initial_prompt AS initial_prompt,
                    t.description AS task_description,
                    s.status AS status,
                    s.created_at AS created_at,
                    s.updated_at AS updated_at
                 FROM sessions s
                 LEFT JOIN workspaces w ON w.id = s.workspace_id
                 LEFT JOIN tasks t ON t.id = w.task_id
                 WHERE (w.project_id = ? OR t.project_id = ?)
                   AND s.deleted_at IS NULL
                   AND s.status = 'inreview'
                 ORDER BY s.updated_at DESC",
                )
                .bind(project_uuid)
                .bind(project_uuid)
                .fetch_all(read_pool)
                .await
                .map_err(db_err)?
            } else {
                sqlx::query_as(
                    "SELECT DISTINCT
                    s.id AS id,
                    s.name AS session_name,
                    t.title AS task_title,
                    s.initial_prompt AS initial_prompt,
                    t.description AS task_description,
                    s.status AS status,
                    s.created_at AS created_at,
                    s.updated_at AS updated_at
                 FROM sessions s
                 LEFT JOIN workspaces w ON w.id = s.workspace_id
                 LEFT JOIN tasks t ON t.id = w.task_id
                 WHERE (w.project_id = ? OR t.project_id = ?)
                   AND s.deleted_at IS NULL
                 ORDER BY s.updated_at DESC",
                )
                .bind(project_uuid)
                .bind(project_uuid)
                .fetch_all(read_pool)
                .await
                .map_err(db_err)?
            };

        for row in legacy_rows {
            let legacy_uuid = row.id.to_string();
            if claimed_legacy_ids.contains(&legacy_uuid) {
                continue;
            }
            let mapped_status = WorkItemStatus::from_legacy_session_status(&row.status)
                .unwrap_or(WorkItemStatus::Queued);
            if !include_archived && mapped_status == WorkItemStatus::Archived {
                continue;
            }
            items.push(WorkItemView {
                id: format!("{LEGACY_SESSION_WORK_ITEM_PREFIX}{legacy_uuid}"),
                project_id: project_id.to_string(),
                desk_stage_id: None,
                title: legacy_display_title(
                    row.session_name.as_deref(),
                    row.task_title.as_deref(),
                    &legacy_uuid,
                ),
                summary: legacy_display_summary(
                    row.initial_prompt.as_deref(),
                    row.task_description.as_deref(),
                ),
                status: mapped_status,
                legacy_session_id: Some(legacy_uuid),
                is_legacy_projected: true,
                approval_note: None,
                created_by: "legacy_session".to_string(),
                created_at: row.created_at,
                updated_at: row.updated_at,
                assignments: Vec::new(),
                artifact_summary: WorkItemArtifactSummary::default(),
                artifacts: Vec::new(),
            });
        }
    }

    sort_work_items(&mut items);
    Ok(items)
}

async fn load_project_assignments(
    read_pool: &SqlitePool,
    project_id: &str,
) -> Result<HashMap<String, Vec<WorkItemAssignmentView>>, OperationsDeskError> {
    let rows: Vec<WorkItemAssignmentRow> = sqlx::query_as(
        "SELECT
            a.id AS id,
            a.work_item_id AS work_item_id,
            a.member_id AS member_id,
            m.name AS member_name,
            m.avatar AS member_avatar,
            m.department AS member_department,
            m.project_id AS member_project_id,
            m.write_access AS member_write_access,
            a.agent_session_id AS agent_session_id,
            a.agent_task_id AS agent_task_id,
            a.workspace_id AS workspace_id,
            a.override_skills_json AS override_skills_json,
            a.override_mcps_json AS override_mcps_json,
            a.write_access AS write_access,
            a.claim_state AS claim_state,
            a.created_at AS created_at,
            a.updated_at AS updated_at
         FROM work_item_assignments a
         JOIN work_items wi ON wi.id = a.work_item_id
         LEFT JOIN collaboration_members m ON m.id = a.member_id
         WHERE wi.project_id = ?
         ORDER BY a.created_at ASC",
    )
    .bind(project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let mut grouped: HashMap<String, Vec<WorkItemAssignmentView>> = HashMap::new();
    for row in rows {
        if row.claim_state == AssignmentClaimState::Released.as_str() {
            continue;
        }
        if !assignment_matches_project(&row, project_id) {
            continue;
        }
        let view = row_into_assignment_view(row);
        grouped
            .entry(view.work_item_id.clone())
            .or_default()
            .push(view);
    }
    Ok(grouped)
}

async fn load_project_artifacts(
    read_pool: &SqlitePool,
    project_id: &str,
) -> Result<HashMap<String, Vec<WorkItemArtifactView>>, OperationsDeskError> {
    let rows: Vec<WorkItemArtifactRow> = sqlx::query_as(
        "SELECT
            art.id AS id,
            art.work_item_id AS work_item_id,
            art.desk_stage_id AS desk_stage_id,
            art.source_kind AS source_kind,
            art.title AS title,
            art.relative_path AS relative_path,
            art.source_member_id AS source_member_id,
            m.name AS source_member_name,
            art.approval_state AS approval_state,
            art.created_at AS created_at,
            art.updated_at AS updated_at
         FROM work_item_artifacts art
         JOIN work_items wi ON wi.id = art.work_item_id
         LEFT JOIN collaboration_members m ON m.id = art.source_member_id
         WHERE wi.project_id = ?
         ORDER BY art.created_at DESC",
    )
    .bind(project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let mut grouped: HashMap<String, Vec<WorkItemArtifactView>> = HashMap::new();
    for row in rows {
        let view = row_into_artifact_view(row);
        grouped
            .entry(view.work_item_id.clone())
            .or_default()
            .push(view);
    }
    Ok(grouped)
}

pub(super) async fn load_persisted_work_item(
    pool: &SqlitePool,
    id: &str,
) -> Result<WorkItemView, OperationsDeskError> {
    let row: Option<WorkItemRow> = sqlx::query_as(
        "SELECT id, project_id, desk_stage_id, title, summary, status,
                legacy_session_id, approval_note, created_by, created_at, updated_at
         FROM work_items
         WHERE id = ?
         LIMIT 1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?;

    let row =
        row.ok_or_else(|| OperationsDeskError::not_found(format!("work item '{id}' not found")))?;

    let assignment_rows: Vec<WorkItemAssignmentRow> = sqlx::query_as(
        "SELECT
            a.id AS id,
            a.work_item_id AS work_item_id,
            a.member_id AS member_id,
            m.name AS member_name,
            m.avatar AS member_avatar,
            m.department AS member_department,
            m.project_id AS member_project_id,
            m.write_access AS member_write_access,
            a.agent_session_id AS agent_session_id,
            a.agent_task_id AS agent_task_id,
            a.workspace_id AS workspace_id,
            a.override_skills_json AS override_skills_json,
            a.override_mcps_json AS override_mcps_json,
            a.write_access AS write_access,
            a.claim_state AS claim_state,
            a.created_at AS created_at,
            a.updated_at AS updated_at
         FROM work_item_assignments a
         LEFT JOIN collaboration_members m ON m.id = a.member_id
         WHERE a.work_item_id = ?
         ORDER BY a.created_at ASC",
    )
    .bind(&row.id)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let assignments: Vec<WorkItemAssignmentView> = assignment_rows
        .into_iter()
        .filter(|a| {
            a.claim_state != AssignmentClaimState::Released.as_str()
                && assignment_matches_project(a, &row.project_id)
        })
        .map(row_into_assignment_view)
        .collect();

    let artifact_rows: Vec<WorkItemArtifactRow> = sqlx::query_as(
        "SELECT
            art.id AS id,
            art.work_item_id AS work_item_id,
            art.desk_stage_id AS desk_stage_id,
            art.source_kind AS source_kind,
            art.title AS title,
            art.relative_path AS relative_path,
            art.source_member_id AS source_member_id,
            m.name AS source_member_name,
            art.approval_state AS approval_state,
            art.created_at AS created_at,
            art.updated_at AS updated_at
         FROM work_item_artifacts art
         LEFT JOIN collaboration_members m ON m.id = art.source_member_id
         WHERE art.work_item_id = ?
         ORDER BY art.created_at DESC",
    )
    .bind(&row.id)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let artifacts: Vec<WorkItemArtifactView> = artifact_rows
        .into_iter()
        .map(row_into_artifact_view)
        .collect();
    let artifact_summary = summarize_artifacts(&artifacts);
    let status = WorkItemStatus::parse(&row.status).ok_or_else(|| {
        OperationsDeskError::internal(format!(
            "unrecognized work_item status '{}' on work_item '{}'",
            row.status, row.id
        ))
    })?;

    Ok(WorkItemView {
        id: row.id,
        project_id: row.project_id,
        desk_stage_id: row.desk_stage_id,
        title: row.title,
        summary: row.summary,
        status,
        legacy_session_id: row.legacy_session_id,
        is_legacy_projected: false,
        approval_note: row.approval_note,
        created_by: row.created_by,
        created_at: row.created_at,
        updated_at: row.updated_at,
        assignments,
        artifact_summary,
        artifacts,
    })
}

async fn load_virtual_legacy_session(
    read_pool: &SqlitePool,
    legacy_uuid: &str,
) -> Result<WorkItemView, OperationsDeskError> {
    let session_uuid = Uuid::parse_str(legacy_uuid)
        .map_err(|_| OperationsDeskError::invalid_argument("invalid legacy session UUID"))?;

    #[derive(FromRow)]
    struct SingleLegacyRow {
        project_id: Option<Uuid>,
        task_project_id: Option<Uuid>,
        session_name: Option<String>,
        task_title: Option<String>,
        initial_prompt: Option<String>,
        task_description: Option<String>,
        status: String,
        created_at: String,
        updated_at: String,
    }

    let row: Option<SingleLegacyRow> = sqlx::query_as(
        "SELECT
            w.project_id AS project_id,
            t.project_id AS task_project_id,
            s.name AS session_name,
            t.title AS task_title,
            s.initial_prompt AS initial_prompt,
            t.description AS task_description,
            s.status AS status,
            s.created_at AS created_at,
            s.updated_at AS updated_at
         FROM sessions s
         LEFT JOIN workspaces w ON w.id = s.workspace_id
         LEFT JOIN tasks t ON t.id = w.task_id
         WHERE s.id = ? AND s.deleted_at IS NULL
         LIMIT 1",
    )
    .bind(session_uuid)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?;

    let row = row.ok_or_else(|| {
        OperationsDeskError::not_found(format!("legacy session '{legacy_uuid}' not found"))
    })?;
    let project_id = row
        .project_id
        .or(row.task_project_id)
        .map(|id| id.to_string())
        .unwrap_or_default();

    Ok(WorkItemView {
        id: format!("{LEGACY_SESSION_WORK_ITEM_PREFIX}{legacy_uuid}"),
        project_id,
        desk_stage_id: None,
        title: legacy_display_title(
            row.session_name.as_deref(),
            row.task_title.as_deref(),
            legacy_uuid,
        ),
        summary: legacy_display_summary(
            row.initial_prompt.as_deref(),
            row.task_description.as_deref(),
        ),
        status: WorkItemStatus::from_legacy_session_status(&row.status)
            .unwrap_or(WorkItemStatus::Queued),
        legacy_session_id: Some(legacy_uuid.to_string()),
        is_legacy_projected: true,
        approval_note: None,
        created_by: "legacy_session".to_string(),
        created_at: row.created_at,
        updated_at: row.updated_at,
        assignments: Vec::new(),
        artifact_summary: WorkItemArtifactSummary::default(),
        artifacts: Vec::new(),
    })
}

async fn load_available_bots(
    read_pool: &SqlitePool,
    project_id: &str,
) -> Result<Vec<OperationsDeskBotSummary>, OperationsDeskError> {
    let rows: Vec<MemberBotRow> = sqlx::query_as(
        "SELECT id, name, avatar, role_id, department, write_access
         FROM collaboration_members
         WHERE project_id = ? OR project_id IS NULL OR project_id = ''
         ORDER BY CASE WHEN project_id = ? THEN 0 ELSE 1 END, name ASC",
    )
    .bind(project_id)
    .bind(project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    Ok(rows
        .into_iter()
        .map(|row| OperationsDeskBotSummary {
            id: row.id,
            name: row.name,
            avatar: row.avatar,
            role_id: row.role_id,
            department: Department::parse(&row.department).unwrap_or(Department::Custom),
            write_access: WriteAccess::parse(&row.write_access).unwrap_or(WriteAccess::ReadOnly),
        })
        .collect())
}

fn inbox_status_urgency_rank(status: WorkItemStatus) -> u8 {
    // Review queue group order (06 §6): pending approval first, then the rework
    // group, then the archive candidates.
    match status {
        WorkItemStatus::PendingApproval => 0,
        WorkItemStatus::ChangesRequested => 1,
        WorkItemStatus::Completed => 2,
        _ => 3,
    }
}

/// Cross-project read-only aggregation for `ops_desk.inbox.list` (Iteration I7).
/// Aggregates unarchived, visible projects' `pending_approval` and (optionally)
/// `completed` work items ordered by urgency, enriched with `Work` and `DeskStage`
/// coordinates for one-click Workspace -> Offices context jumps.
pub(super) async fn load_cross_project_inbox(
    read_pool: &SqlitePool,
    project_filter: Option<&str>,
    include_completed: bool,
) -> Result<OperationsDeskInboxResponse, OperationsDeskError> {
    let normalized_filter = match project_filter {
        Some(raw) if !raw.trim().is_empty() => Some(normalize_project_id(raw)?),
        _ => None,
    };

    #[derive(FromRow)]
    struct ActiveProjectRow {
        id: Uuid,
        name: String,
    }

    let active_projects: Vec<ActiveProjectRow> = sqlx::query_as(
        "SELECT id, name
         FROM projects
         WHERE COALESCE(hidden, 0) = 0 AND archived_at IS NULL
         ORDER BY name ASC",
    )
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let mut project_names: HashMap<String, String> = HashMap::new();
    for row in active_projects {
        let project_id = row.id.to_string();
        if normalized_filter
            .as_deref()
            .is_some_and(|filter| filter != project_id)
        {
            continue;
        }
        project_names.insert(project_id, row.name);
    }

    if project_names.is_empty() {
        return Ok(OperationsDeskInboxResponse::default());
    }

    let candidate_work_item_projects: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT project_id
         FROM work_items
         WHERE status IN ('pending_approval', 'changes_requested')
            OR (? = 1 AND status = 'completed')",
    )
    .bind(i32::from(include_completed))
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    // Legacy virtual rows only ever project `inreview` sessions (pending approval);
    // legacy `done` sessions no longer enter the archive group (I8, 06 §6).
    let candidate_legacy_projects: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT project_id FROM (
            SELECT w.project_id AS project_id
            FROM sessions s
            JOIN workspaces w ON w.id = s.workspace_id
            WHERE s.deleted_at IS NULL
              AND w.project_id IS NOT NULL
              AND s.status = 'inreview'
            UNION
            SELECT t.project_id AS project_id
            FROM sessions s
            JOIN workspaces w ON w.id = s.workspace_id
            JOIN tasks t ON t.id = w.task_id
            WHERE s.deleted_at IS NULL
              AND t.project_id IS NOT NULL
              AND s.status = 'inreview'
        )",
    )
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let mut candidate_project_ids: HashSet<String> = HashSet::new();
    for raw_id in candidate_work_item_projects {
        if let Ok(canonical) = normalize_project_id(&raw_id)
            && project_names.contains_key(&canonical)
        {
            candidate_project_ids.insert(canonical);
        }
    }
    for project_uuid in candidate_legacy_projects {
        let id = project_uuid.to_string();
        if project_names.contains_key(&id) {
            candidate_project_ids.insert(id);
        }
    }

    let mut sorted_project_ids: Vec<String> = candidate_project_ids.into_iter().collect();
    sorted_project_ids.sort();

    #[derive(FromRow)]
    struct WorkItemWorkLinkRow {
        id: String,
        work_id: Option<String>,
    }

    #[derive(FromRow)]
    struct WorkTitleRow {
        id: String,
        title: String,
    }

    #[derive(FromRow)]
    struct DeskStageMetaRow {
        id: String,
        stage_key: String,
        name: String,
    }

    let mut inbox_items: Vec<OperationsDeskInboxItem> = Vec::new();
    let mut metric_work_item_ids: Vec<String> = Vec::new();
    let mut bots_by_project: BTreeMap<String, Vec<OperationsDeskBotSummary>> = BTreeMap::new();
    for project_id in sorted_project_ids {
        let Some(project_name) = project_names.get(&project_id).cloned() else {
            continue;
        };

        let relevant_items = load_project_work_items_filtered(
            read_pool,
            &project_id,
            false,
            Some(include_completed),
        )
        .await?;
        if relevant_items.is_empty() {
            continue;
        }

        let available_bots = load_available_bots(read_pool, &project_id).await?;
        bots_by_project.insert(project_id.clone(), available_bots);

        let work_links: Vec<WorkItemWorkLinkRow> = sqlx::query_as(
            "SELECT id, work_id FROM work_items WHERE project_id = ? AND work_id IS NOT NULL",
        )
        .bind(&project_id)
        .fetch_all(read_pool)
        .await
        .map_err(db_err)?;
        let work_id_by_item: HashMap<String, String> = work_links
            .into_iter()
            .filter_map(|row| row.work_id.map(|work_id| (row.id, work_id)))
            .collect();

        let works: Vec<WorkTitleRow> =
            sqlx::query_as("SELECT id, title FROM works WHERE project_id = ?")
                .bind(&project_id)
                .fetch_all(read_pool)
                .await
                .map_err(db_err)?;
        let work_title_by_id: HashMap<String, String> =
            works.into_iter().map(|row| (row.id, row.title)).collect();

        let stages: Vec<DeskStageMetaRow> =
            sqlx::query_as("SELECT id, stage_key, name FROM desk_stages WHERE project_id = ?")
                .bind(&project_id)
                .fetch_all(read_pool)
                .await
                .map_err(db_err)?;
        let stage_meta_by_id: HashMap<String, (String, String)> = stages
            .into_iter()
            .map(|row| (row.id, (row.stage_key, row.name)))
            .collect();

        for work_item in relevant_items {
            let work_id = work_id_by_item.get(&work_item.id).cloned();
            let work_title = work_id
                .as_ref()
                .and_then(|id| work_title_by_id.get(id).cloned());
            let (desk_stage_key, desk_stage_name) = work_item
                .desk_stage_id
                .as_ref()
                .and_then(|stage_id| stage_meta_by_id.get(stage_id))
                .map(|(stage_key, name)| (Some(stage_key.clone()), Some(name.clone())))
                .unwrap_or((None, None));

            // `file_count` honestly reports the registered deliverable count for
            // materialized work items and stays `None` for legacy virtual rows —
            // a virtual row never fabricates a zero (plan §7.2 item 2).
            let file_count = if work_item.is_legacy_projected {
                None
            } else {
                Some(work_item.artifact_summary.total_count)
            };
            if !work_item.is_legacy_projected {
                metric_work_item_ids.push(work_item.id.clone());
            }
            inbox_items.push(OperationsDeskInboxItem {
                work_item,
                project_name: project_name.clone(),
                work_id,
                work_title,
                desk_stage_key,
                desk_stage_name,
                open_annotation_count: 0,
                file_count,
                current_review_round: 1,
            });
        }
    }

    // One batched metrics aggregate for the whole inbox — never a per-row query.
    let review_metrics =
        super::review::load_inbox_review_metrics(read_pool, &metric_work_item_ids).await?;
    for entry in inbox_items.iter_mut() {
        if let Some((open_count, current_round)) = review_metrics.get(&entry.work_item.id) {
            entry.open_annotation_count = *open_count;
            entry.current_review_round = *current_round;
        }
    }

    inbox_items.sort_by(|a, b| {
        inbox_status_urgency_rank(a.work_item.status)
            .cmp(&inbox_status_urgency_rank(b.work_item.status))
            .then_with(|| {
                b.work_item
                    .artifact_summary
                    .pending_count
                    .cmp(&a.work_item.artifact_summary.pending_count)
            })
            .then_with(|| {
                normalize_sort_timestamp(&b.work_item.updated_at)
                    .cmp(&normalize_sort_timestamp(&a.work_item.updated_at))
            })
            .then_with(|| {
                normalize_sort_timestamp(&a.work_item.created_at)
                    .cmp(&normalize_sort_timestamp(&b.work_item.created_at))
            })
            .then_with(|| a.work_item.id.cmp(&b.work_item.id))
    });

    let pending_approval_count = inbox_items
        .iter()
        .filter(|entry| entry.work_item.status == WorkItemStatus::PendingApproval)
        .count() as u32;
    let completed_count = inbox_items
        .iter()
        .filter(|entry| entry.work_item.status == WorkItemStatus::Completed)
        .count() as u32;
    let pending_artifact_count = inbox_items
        .iter()
        .map(|entry| entry.work_item.artifact_summary.pending_count)
        .sum();
    let total_count = inbox_items.len() as u32;
    let changes_requested_count = inbox_items
        .iter()
        .filter(|entry| entry.work_item.status == WorkItemStatus::ChangesRequested)
        .count() as u32;

    Ok(OperationsDeskInboxResponse {
        pending_approval_count,
        completed_count,
        pending_artifact_count,
        total_count,
        changes_requested_count,
        items: inbox_items,
        bots_by_project,
    })
}
