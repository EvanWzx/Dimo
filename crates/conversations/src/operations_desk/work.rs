//! Write path for `ops_desk.work.create` (Iteration I5): idempotently instantiates
//! the project's `DeskStage` topology from a `FlowBlueprint` and opens one new
//! business `Work` with one initial queued `WorkItem` per stage — atomically.

use api_types::{WorkCreateResult, WorkItemStatus};
use sqlx::SqlitePool;
use uuid::Uuid;

use super::{
    OperationsDeskError, db_err, normalize_non_empty, normalize_project_id, now_utc_iso, topology,
};
use crate::asset_registry::flow_blueprint::{
    DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF, FlowBlueprintTopology,
    resolve_flow_blueprint_topology,
};

/// Request payload for creating one business `Work` instance (`ops_desk.work.create`).
#[derive(Debug, Clone, Default)]
pub struct CreateWorkRequest {
    pub project_id: String,
    pub title: String,
    pub flow_blueprint_ref: Option<String>,
}

/// Creates one `Work` business instance for the project.
///
/// Atomic transaction contents:
/// 1. idempotent upsert of the project's `desk_stages` by `(project_id, stage_key)`
///    (repeat works never duplicate stages or edges; runtime columns `status` and
///    `group_space_id` are deliberately not overwritten);
/// 2. exactly one new `works` row for this business instance;
/// 3. exactly one initial `queued` `WorkItem` per stage, linked to both the work
///    and the stage, titled `"<stage name> · <work title>"`.
///
/// `planned_start_at` / `planned_end_at` stay NULL because the blueprint declares
/// no concrete durations — schedule data is never fabricated.
pub(super) async fn create_work(
    read_pool: &SqlitePool,
    write_pool: &SqlitePool,
    req: CreateWorkRequest,
) -> Result<WorkCreateResult, OperationsDeskError> {
    let project_id = normalize_project_id(&req.project_id)?;
    let title = normalize_non_empty(&req.title, "title")?;
    let project_uuid = Uuid::parse_str(&project_id)
        .map_err(|_| OperationsDeskError::not_found(format!("project '{project_id}' not found")))?;

    let blueprint_ref =
        resolve_blueprint_ref(read_pool, &project_id, req.flow_blueprint_ref.as_deref()).await?;
    let topology = resolve_flow_blueprint_topology(read_pool, &blueprint_ref)
        .await
        .map_err(|err| {
            OperationsDeskError::internal(format!("resolve flow blueprint: {}", err.message))
        })?
        .ok_or_else(|| {
            OperationsDeskError::not_found(format!(
                "flow blueprint '{blueprint_ref}' is not registered in the local asset registry"
            ))
        })?;

    let now = now_utc_iso();
    let work_id = Uuid::new_v4().to_string();
    let mut tx = write_pool.begin().await.map_err(db_err)?;

    // Check active/non-hidden/non-archived state inside the write transaction to close TOCTOU races.
    ensure_project_active_in_tx(&mut tx, project_uuid, &project_id).await?;

    upsert_desk_stages(&mut tx, &project_id, &topology, &now).await?;

    sqlx::query(
        "INSERT INTO works (id, project_id, title, flow_blueprint_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&work_id)
    .bind(&project_id)
    .bind(&title)
    .bind(&blueprint_ref)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(db_err)?;

    let stage_ids = load_stage_ids_in_tx(&mut tx, &project_id).await?;
    insert_initial_work_items(
        &mut tx,
        &project_id,
        &work_id,
        &title,
        &topology,
        &stage_ids,
        &now,
    )
    .await?;

    tx.commit().await.map_err(db_err)?;

    let topology_snapshot = topology::load_topology_snapshot(read_pool, &project_id).await?;
    Ok(WorkCreateResult {
        work_id,
        topology: topology_snapshot,
    })
}

pub(super) async fn ensure_project_active_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    uuid: Uuid,
    project_id: &str,
) -> Result<(), OperationsDeskError> {
    let row: Option<(bool, Option<String>)> =
        sqlx::query_as("SELECT hidden, archived_at FROM projects WHERE id = ? LIMIT 1")
            .bind(uuid)
            .fetch_optional(&mut **tx)
            .await
            .map_err(db_err)?;
    match row {
        None | Some((true, _)) => Err(OperationsDeskError::not_found(format!(
            "project '{project_id}' not found"
        ))),
        Some((false, Some(_))) => Err(OperationsDeskError::conflict(format!(
            "project '{project_id}' is archived; restore it before creating new work"
        ))),
        Some((false, None)) => Ok(()),
    }
}

/// Blueprint ref resolution order: explicit command argument, then the project's
/// declared `ProjectContext` binding, then the canonical `quant-analysis` default.
async fn resolve_blueprint_ref(
    read_pool: &SqlitePool,
    project_id: &str,
    explicit: Option<&str>,
) -> Result<String, OperationsDeskError> {
    if let Some(reference) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok(reference.to_string());
    }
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
        return Ok(reference);
    }
    Ok(DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF.to_string())
}

async fn upsert_desk_stages(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    project_id: &str,
    topology: &FlowBlueprintTopology,
    now: &str,
) -> Result<(), OperationsDeskError> {
    for stage in &topology.stages {
        let edges_json = serde_json::to_string(&stage.edges).map_err(|err| {
            OperationsDeskError::internal(format!(
                "serialize edges for stage '{}': {err}",
                stage.stage_key
            ))
        })?;
        let position_json = serde_json::to_string(&stage.position).map_err(|err| {
            OperationsDeskError::internal(format!(
                "serialize position for stage '{}': {err}",
                stage.stage_key
            ))
        })?;
        let exit_contract_json = serde_json::to_string(&stage.exit_contract).map_err(|err| {
            OperationsDeskError::internal(format!(
                "serialize exit contract for stage '{}': {err}",
                stage.stage_key
            ))
        })?;
        sqlx::query(
            "INSERT INTO desk_stages (
                id, project_id, stage_key, name, status, group_space_id,
                edges_json, position_json, exit_contract_json, sort_order,
                created_at, updated_at
             ) VALUES (?, ?, ?, ?, 'pending', NULL, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (project_id, stage_key) DO UPDATE SET
                name = excluded.name,
                edges_json = excluded.edges_json,
                position_json = excluded.position_json,
                exit_contract_json = excluded.exit_contract_json,
                sort_order = excluded.sort_order,
                updated_at = excluded.updated_at",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(project_id)
        .bind(&stage.stage_key)
        .bind(&stage.name)
        .bind(&edges_json)
        .bind(&position_json)
        .bind(&exit_contract_json)
        .bind(stage.sort_order)
        .bind(now)
        .bind(now)
        .execute(&mut **tx)
        .await
        .map_err(db_err)?;
    }
    Ok(())
}

async fn load_stage_ids_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    project_id: &str,
) -> Result<std::collections::HashMap<String, String>, OperationsDeskError> {
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT stage_key, id FROM desk_stages WHERE project_id = ?")
            .bind(project_id)
            .fetch_all(&mut **tx)
            .await
            .map_err(db_err)?;
    Ok(rows.into_iter().collect())
}

async fn insert_initial_work_items(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    project_id: &str,
    work_id: &str,
    work_title: &str,
    topology: &FlowBlueprintTopology,
    stage_ids: &std::collections::HashMap<String, String>,
    now: &str,
) -> Result<(), OperationsDeskError> {
    for stage in &topology.stages {
        let Some(stage_id) = stage_ids.get(&stage.stage_key) else {
            return Err(OperationsDeskError::internal(format!(
                "desk stage '{}' missing after topology upsert",
                stage.stage_key
            )));
        };
        let title = format!("{} · {}", stage.name, work_title);
        sqlx::query(
            "INSERT INTO work_items (
                id, project_id, desk_stage_id, work_id, title, summary, status,
                legacy_session_id, approval_note, created_by, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, '', ?, NULL, NULL, 'user', ?, ?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(project_id)
        .bind(stage_id)
        .bind(work_id)
        .bind(&title)
        .bind(WorkItemStatus::Queued.as_str())
        .bind(now)
        .bind(now)
        .execute(&mut **tx)
        .await
        .map_err(db_err)?;
    }
    Ok(())
}
