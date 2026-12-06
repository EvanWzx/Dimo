//! Read projection for the `Offices` topology snapshot (`ops_desk.topology.get`):
//! `DeskStage` canvas nodes, flattened `flow`/`loop` edges, and per-`DeskRun`
//! Gantt rows with `WorkItem` bars — all strictly scoped to one project.

use std::collections::HashMap;

use api_types::{
    AssignmentClaimState, Department, DeskRunGanttRow, DeskStageEdge, DeskStageEdgeKind,
    DeskStagePosition, DeskStageStatus, DeskStageSummary, GanttBar, GanttBarClaimedMember,
    OfficeTopologySnapshot, WorkItemStatus,
};
use sqlx::{FromRow, SqlitePool};

use super::{OperationsDeskError, db_err, normalize_project_id};
use crate::asset_registry::flow_blueprint::resolve_flow_blueprint_topology;

#[derive(FromRow)]
struct DeskStageRow {
    id: String,
    stage_key: String,
    name: String,
    group_space_id: Option<String>,
    edges_json: String,
    position_json: String,
    exit_contract_json: String,
}

#[derive(FromRow)]
struct DeskRunRow {
    id: String,
    run_label: String,
    created_at: String,
}

#[derive(FromRow)]
struct GanttWorkItemRow {
    id: String,
    desk_run_id: Option<String>,
    desk_stage_id: Option<String>,
    title: String,
    status: String,
    planned_start_at: Option<String>,
    planned_end_at: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
}

#[derive(FromRow)]
struct GanttAssignmentRow {
    work_item_id: String,
    member_id: String,
    claim_state: String,
}

/// Derives a run-level status from its `WorkItem` statuses without a new enum.
/// Precedence (first match wins): any `pending_approval`; then any `changes_requested`
/// (boss-requested rework must stay visible instead of masquerading as `queued`);
/// then any `active`; then a non-empty run whose items are all `completed`/`archived`
/// is `completed`; everything else (including empty runs) is `queued`.
pub(super) fn derive_run_status(statuses: &[WorkItemStatus]) -> WorkItemStatus {
    if statuses.contains(&WorkItemStatus::PendingApproval) {
        return WorkItemStatus::PendingApproval;
    }
    if statuses.contains(&WorkItemStatus::ChangesRequested) {
        return WorkItemStatus::ChangesRequested;
    }
    if statuses.contains(&WorkItemStatus::Active) {
        return WorkItemStatus::Active;
    }
    if !statuses.is_empty()
        && statuses
            .iter()
            .all(|s| matches!(s, WorkItemStatus::Completed | WorkItemStatus::Archived))
    {
        return WorkItemStatus::Completed;
    }
    WorkItemStatus::Queued
}

/// Derives a live stage status from the statuses of the project's `WorkItem`s
/// sitting at that stage. Precedence (first match wins): any `pending_approval`
/// yields `waiting_gate` (the desk is blocked on a human gate); then any
/// `changes_requested` or `active` yields `active`; then a non-empty set whose
/// items are all `completed`/`archived` yields `completed`; everything else
/// (including no items at all) yields `pending`. `blocked` is intentionally
/// never derived in I5 because no source state feeds it yet.
pub(super) fn derive_stage_status(statuses: &[WorkItemStatus]) -> DeskStageStatus {
    if statuses.contains(&WorkItemStatus::PendingApproval) {
        return DeskStageStatus::WaitingGate;
    }
    if statuses.contains(&WorkItemStatus::ChangesRequested)
        || statuses.contains(&WorkItemStatus::Active)
    {
        return DeskStageStatus::Active;
    }
    if !statuses.is_empty()
        && statuses
            .iter()
            .all(|s| matches!(s, WorkItemStatus::Completed | WorkItemStatus::Archived))
    {
        return DeskStageStatus::Completed;
    }
    DeskStageStatus::Pending
}

/// Loads the complete `Offices` topology snapshot for one project.
pub(super) async fn load_topology_snapshot(
    read_pool: &SqlitePool,
    project_id: &str,
) -> Result<OfficeTopologySnapshot, OperationsDeskError> {
    let canonical_project_id = normalize_project_id(project_id)?;

    // The stored `desk_stages.status` column is deliberately not read here: it is
    // reserved for later explicit overrides, while the snapshot derives the live
    // status from work items (a stored default of 'pending' would otherwise stay
    // frozen forever because nothing in I5 writes it).
    let stage_rows: Vec<DeskStageRow> = sqlx::query_as(
        "SELECT id, stage_key, name, group_space_id, edges_json,
                position_json, exit_contract_json
         FROM desk_stages
         WHERE project_id = ?
         ORDER BY sort_order ASC, created_at ASC, id ASC",
    )
    .bind(&canonical_project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let flow_blueprint_ref =
        resolve_snapshot_blueprint_ref(read_pool, &canonical_project_id).await?;
    let stage_departments = load_stage_departments(read_pool, flow_blueprint_ref.as_deref()).await;
    let members_by_department =
        load_project_members_by_department(read_pool, &canonical_project_id).await?;
    let pending_artifacts_by_stage =
        load_pending_artifacts_by_stage(read_pool, &canonical_project_id).await?;
    let work_item_statuses_by_stage =
        load_stage_work_item_statuses(read_pool, &canonical_project_id).await?;

    let mut stages = Vec::with_capacity(stage_rows.len());
    let mut edges = Vec::new();
    for row in &stage_rows {
        let status = derive_stage_status(
            work_item_statuses_by_stage
                .get(&row.id)
                .map(Vec::as_slice)
                .unwrap_or(&[]),
        );
        let position = parse_position_json(&row.position_json);
        let exit_contract = serde_json::from_str(&row.exit_contract_json)
            .unwrap_or(serde_json::Value::Object(serde_json::Map::new()));
        let member_ids = stage_departments
            .get(&row.stage_key)
            .and_then(|department| members_by_department.get(department))
            .cloned()
            .unwrap_or_default();
        let pending_artifact_count = pending_artifacts_by_stage
            .get(&row.id)
            .copied()
            .unwrap_or(0);

        for (index, spec) in parse_edge_specs(&row.edges_json).iter().enumerate() {
            edges.push(DeskStageEdge {
                id: format!("{}->{}#{index}", row.stage_key, spec.target_stage_key),
                source_stage_key: row.stage_key.clone(),
                target_stage_key: spec.target_stage_key.clone(),
                edge_kind: spec.edge_kind,
                deliverable_label: spec.deliverable_label.clone(),
                requires_approval: spec.requires_approval,
            });
        }

        stages.push(DeskStageSummary {
            id: row.id.clone(),
            stage_key: row.stage_key.clone(),
            name: row.name.clone(),
            status,
            group_space_id: row.group_space_id.clone(),
            member_ids,
            position,
            exit_contract,
            pending_artifact_count,
        });
    }

    let runs = load_gantt_runs(read_pool, &canonical_project_id).await?;

    Ok(OfficeTopologySnapshot {
        project_id: canonical_project_id,
        flow_blueprint_ref,
        stages,
        edges,
        runs,
    })
}

/// The snapshot-level blueprint ref describes where the project's stage topology
/// came from: the project's declared `ProjectContext` binding wins, otherwise the
/// most recent run that carried a ref.
async fn resolve_snapshot_blueprint_ref(
    read_pool: &SqlitePool,
    project_id: &str,
) -> Result<Option<String>, OperationsDeskError> {
    let context_ref: Option<String> = sqlx::query_scalar(
        "SELECT flow_blueprint_ref FROM project_contexts WHERE project_id = ? LIMIT 1",
    )
    .bind(project_id)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?
    .flatten();
    if let Some(reference) = context_ref
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        return Ok(Some(reference));
    }

    let run_ref: Option<String> = sqlx::query_scalar(
        "SELECT flow_blueprint_ref FROM desk_runs
         WHERE project_id = ? AND flow_blueprint_ref IS NOT NULL
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1",
    )
    .bind(project_id)
    .fetch_optional(read_pool)
    .await
    .map_err(db_err)?
    .flatten();
    Ok(run_ref
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty()))
}

/// Maps `stage_key` -> blueprint `Department` by re-resolving the blueprint manifest.
/// Resolution failures degrade to an empty map (member lists simply stay empty),
/// because the topology read must never fail on a missing or edited asset.
async fn load_stage_departments(
    read_pool: &SqlitePool,
    flow_blueprint_ref: Option<&str>,
) -> HashMap<String, Department> {
    let mut map = HashMap::new();
    let Some(reference) = flow_blueprint_ref else {
        return map;
    };
    let Ok(Some(topology)) = resolve_flow_blueprint_topology(read_pool, reference).await else {
        return map;
    };
    for stage in topology.stages {
        if let Some(department) = stage.department {
            map.insert(stage.stage_key, department);
        }
    }
    map
}

async fn load_project_members_by_department(
    read_pool: &SqlitePool,
    project_id: &str,
) -> Result<HashMap<Department, Vec<String>>, OperationsDeskError> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, department FROM collaboration_members
         WHERE project_id = ?
         ORDER BY name ASC, id ASC",
    )
    .bind(project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let mut grouped: HashMap<Department, Vec<String>> = HashMap::new();
    for (member_id, raw_department) in rows {
        let Some(department) = Department::parse(&raw_department) else {
            continue;
        };
        grouped.entry(department).or_default().push(member_id);
    }
    Ok(grouped)
}

/// Counts `pending` deliverables per stage, attributed through the owning
/// `WorkItem`'s `desk_stage_id` (not the artifact's own optional column).
async fn load_pending_artifacts_by_stage(
    read_pool: &SqlitePool,
    project_id: &str,
) -> Result<HashMap<String, u32>, OperationsDeskError> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT wi.desk_stage_id AS stage_id, COUNT(*) AS pending_count
         FROM work_item_artifacts art
         JOIN work_items wi ON wi.id = art.work_item_id
         WHERE wi.project_id = ?
           AND wi.desk_stage_id IS NOT NULL
           AND wi.status NOT IN ('completed', 'archived')
           AND art.approval_state = 'pending'
         GROUP BY wi.desk_stage_id",
    )
    .bind(project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    Ok(rows
        .into_iter()
        .map(|(stage_id, count)| (stage_id, count.max(0) as u32))
        .collect())
}

/// Loads the statuses of every project `WorkItem` attached to a stage — across
/// all runs (and including run-less items placed at a desk through the I4 path),
/// because a desk's live state reflects all work sitting at it. One query for the
/// whole project, grouped in memory; unknown status strings are skipped rather
/// than failing the read, mirroring the artifact-count loaders.
async fn load_stage_work_item_statuses(
    read_pool: &SqlitePool,
    project_id: &str,
) -> Result<HashMap<String, Vec<WorkItemStatus>>, OperationsDeskError> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT desk_stage_id, status FROM work_items
         WHERE project_id = ? AND desk_stage_id IS NOT NULL",
    )
    .bind(project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let mut grouped: HashMap<String, Vec<WorkItemStatus>> = HashMap::new();
    for (stage_id, raw_status) in rows {
        let Some(status) = WorkItemStatus::parse(&raw_status) else {
            continue;
        };
        grouped.entry(stage_id).or_default().push(status);
    }
    Ok(grouped)
}

async fn load_gantt_runs(
    read_pool: &SqlitePool,
    project_id: &str,
) -> Result<Vec<DeskRunGanttRow>, OperationsDeskError> {
    // `rowid` tiebreak keeps same-millisecond rows in strict insertion order.
    let run_rows: Vec<DeskRunRow> = sqlx::query_as(
        "SELECT id, run_label, created_at
         FROM desk_runs
         WHERE project_id = ?
         ORDER BY created_at ASC, rowid ASC",
    )
    .bind(project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;
    if run_rows.is_empty() {
        return Ok(Vec::new());
    }

    let item_rows: Vec<GanttWorkItemRow> = sqlx::query_as(
        "SELECT wi.id, wi.desk_run_id, wi.desk_stage_id, wi.title, wi.status,
                wi.planned_start_at, wi.planned_end_at, wi.started_at, wi.completed_at
         FROM work_items wi
         JOIN desk_runs dr ON dr.id = wi.desk_run_id
         WHERE dr.project_id = ?
         ORDER BY wi.created_at ASC, wi.rowid ASC",
    )
    .bind(project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let assignment_rows: Vec<GanttAssignmentRow> = sqlx::query_as(
        "SELECT a.work_item_id, a.member_id, a.claim_state
         FROM work_item_assignments a
         JOIN work_items wi ON wi.id = a.work_item_id
         JOIN desk_runs dr ON dr.id = wi.desk_run_id
         WHERE dr.project_id = ? AND a.claim_state != 'released'
         ORDER BY a.created_at ASC",
    )
    .bind(project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let pending_rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT art.work_item_id, COUNT(*) AS pending_count
         FROM work_item_artifacts art
         JOIN work_items wi ON wi.id = art.work_item_id
         JOIN desk_runs dr ON dr.id = wi.desk_run_id
         WHERE dr.project_id = ?
           AND wi.status NOT IN ('completed', 'archived')
           AND art.approval_state = 'pending'
         GROUP BY art.work_item_id",
    )
    .bind(project_id)
    .fetch_all(read_pool)
    .await
    .map_err(db_err)?;

    let mut assignments_by_item: HashMap<String, Vec<GanttBarClaimedMember>> = HashMap::new();
    for row in assignment_rows {
        assignments_by_item
            .entry(row.work_item_id)
            .or_default()
            .push(GanttBarClaimedMember {
                member_id: row.member_id,
                claim_state: AssignmentClaimState::parse(&row.claim_state)
                    .unwrap_or(AssignmentClaimState::Claimed),
            });
    }
    let pending_by_item: HashMap<String, u32> = pending_rows
        .into_iter()
        .map(|(id, count)| (id, count.max(0) as u32))
        .collect();

    let stage_order = load_stage_sort_order(read_pool, project_id).await?;

    let mut bars_by_run: HashMap<String, Vec<(i64, GanttBar)>> = HashMap::new();
    let mut statuses_by_run: HashMap<String, Vec<WorkItemStatus>> = HashMap::new();
    for row in item_rows {
        let Some(run_id) = row.desk_run_id.clone() else {
            continue;
        };
        let Some(desk_stage_id) = row
            .desk_stage_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let status = WorkItemStatus::parse(&row.status).ok_or_else(|| {
            OperationsDeskError::internal(format!(
                "unrecognized work_item status '{}' on work_item '{}'",
                row.status, row.id
            ))
        })?;
        statuses_by_run
            .entry(run_id.clone())
            .or_default()
            .push(status);
        let sort_order = stage_order.get(&desk_stage_id).copied().unwrap_or(i64::MAX);
        let claimed_member_ids = assignments_by_item
            .get(&row.id)
            .cloned()
            .unwrap_or_default();
        let pending_artifact_count = pending_by_item.get(&row.id).copied().unwrap_or(0);
        bars_by_run.entry(run_id).or_default().push((
            sort_order,
            GanttBar {
                work_item_id: row.id,
                desk_stage_id,
                title: row.title,
                status,
                planned_start_at: row.planned_start_at,
                planned_end_at: row.planned_end_at,
                started_at: row.started_at,
                completed_at: row.completed_at,
                claimed_member_ids,
                pending_artifact_count,
            },
        ));
    }

    let mut runs = Vec::with_capacity(run_rows.len());
    for run in run_rows {
        let mut bars = bars_by_run.remove(&run.id).unwrap_or_default();
        // Bars stay grouped by `desk_stage_id` in stage-topology order so the Gantt
        // lane renders contiguous stage blocks without re-sorting client-side.
        bars.sort_by(|(order_a, bar_a), (order_b, bar_b)| {
            order_a
                .cmp(order_b)
                .then_with(|| bar_a.desk_stage_id.cmp(&bar_b.desk_stage_id))
                .then_with(|| bar_a.work_item_id.cmp(&bar_b.work_item_id))
        });
        let statuses = statuses_by_run.remove(&run.id).unwrap_or_default();
        runs.push(DeskRunGanttRow {
            id: run.id,
            run_label: run.run_label,
            status: derive_run_status(&statuses),
            created_at: run.created_at,
            bars: bars.into_iter().map(|(_, bar)| bar).collect(),
        });
    }
    Ok(runs)
}

async fn load_stage_sort_order(
    read_pool: &SqlitePool,
    project_id: &str,
) -> Result<HashMap<String, i64>, OperationsDeskError> {
    let rows: Vec<(String, i64)> =
        sqlx::query_as("SELECT id, sort_order FROM desk_stages WHERE project_id = ?")
            .bind(project_id)
            .fetch_all(read_pool)
            .await
            .map_err(db_err)?;
    Ok(rows.into_iter().collect())
}

fn parse_position_json(raw: &str) -> DeskStagePosition {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return DeskStagePosition::default();
    };
    DeskStagePosition {
        x: value
            .get("x")
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0),
        y: value
            .get("y")
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0),
    }
}

fn parse_edge_specs(raw: &str) -> Vec<api_types::DeskStageEdgeSpec> {
    serde_json::from_str::<Vec<api_types::DeskStageEdgeSpec>>(raw).unwrap_or_else(|_| {
        // Tolerate partially malformed persisted rows entry-by-entry rather than
        // dropping every edge of the stage.
        let Ok(values) = serde_json::from_str::<Vec<serde_json::Value>>(raw) else {
            return Vec::new();
        };
        values
            .iter()
            .filter_map(|value| {
                let target = value.get("target_stage_key")?.as_str()?.trim().to_string();
                if target.is_empty() {
                    return None;
                }
                let kind = DeskStageEdgeKind::parse(value.get("edge_kind")?.as_str()?)?;
                Some(api_types::DeskStageEdgeSpec {
                    target_stage_key: target,
                    edge_kind: kind,
                    deliverable_label: value
                        .get("deliverable_label")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    requires_approval: value
                        .get("requires_approval")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(false),
                })
            })
            .collect()
    })
}
