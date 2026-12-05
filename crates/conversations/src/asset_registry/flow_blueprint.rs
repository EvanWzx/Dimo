//! `FlowBlueprint` topology parsing and resolution (Iteration I5).
//!
//! Extracts the `DeskStage` topology (stage keys, names, departments, canvas
//! positions, exit contracts, and directed `flow`/`loop` edges) from a
//! `flow_blueprint` asset manifest so `OperationsDesk` can instantiate project
//! topology without duplicating blueprint data.

use api_types::{AssetKind, Department, DeskStageEdgeKind, DeskStageEdgeSpec, DeskStagePosition};
use serde_json::Value;
use sqlx::SqlitePool;

use super::QUANT_ANALYSIS_FLOW_BLUEPRINT_MANIFEST;
use crate::collaboration::CollaborationError;

/// Canonical asset id of the builtin `quant-analysis` 3-Desk sample topology
/// (数据收集 → 宏微观分析 → 持仓建议 plus a loop feedback edge).
pub const DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF: &str =
    "local/flow_blueprint/quant-analysis@1.0.0";

/// One `DeskStage` template parsed from a `FlowBlueprint` manifest.
#[derive(Debug, Clone, PartialEq)]
pub struct FlowBlueprintStageTopology {
    pub stage_key: String,
    pub name: String,
    pub department: Option<Department>,
    pub position: DeskStagePosition,
    pub exit_contract: Value,
    pub edges: Vec<DeskStageEdgeSpec>,
    pub sort_order: i64,
}

/// Ordered stage topology extracted from one `FlowBlueprint` manifest.
#[derive(Debug, Clone, PartialEq)]
pub struct FlowBlueprintTopology {
    pub stages: Vec<FlowBlueprintStageTopology>,
}

/// Parses the `stages` array of a `flow_blueprint` manifest into an ordered topology.
///
/// Tolerance rules (blueprint authoring is user-facing, so instantiation degrades
/// gracefully instead of rejecting the whole blueprint):
/// - stages without a usable `stage_key` are skipped;
/// - malformed edge entries are skipped;
/// - when no stage declares any edge and there are at least two stages, a sequential
///   `flow` chain is synthesized because an ordered stage list *is* pipeline semantics
///   (this is how pre-I5 blueprints such as `quant-multi-model-dev` gain their edges);
/// - `exit_contract` arrays are normalized to `{ "deliverables": [...] }` objects and
///   a stage-level `requires_user_gate` boolean is folded into the object shape.
pub fn parse_flow_blueprint_topology(manifest_json: &str) -> Result<FlowBlueprintTopology, String> {
    let value: Value = serde_json::from_str(manifest_json)
        .map_err(|err| format!("invalid flow blueprint manifest JSON: {err}"))?;
    let stages_value = value
        .get("stages")
        .and_then(Value::as_array)
        .ok_or_else(|| "flow blueprint manifest is missing a 'stages' array".to_string())?;

    let mut stages = Vec::new();
    for (index, stage_value) in stages_value.iter().enumerate() {
        let Some(stage_key) = stage_value
            .get("stage_key")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let name = stage_value
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(stage_key)
            .to_string();
        let department = stage_value
            .get("department")
            .and_then(Value::as_str)
            .and_then(Department::parse);
        let position = parse_position(stage_value.get("position"), index);
        let exit_contract = normalize_exit_contract(stage_value);
        let edges = parse_edges(stage_value.get("edges"));
        stages.push(FlowBlueprintStageTopology {
            stage_key: stage_key.to_string(),
            name,
            department,
            position,
            exit_contract,
            edges,
            sort_order: index as i64,
        });
    }

    if stages.is_empty() {
        return Err("flow blueprint manifest declares no usable stages".to_string());
    }

    if stages.len() >= 2 && stages.iter().all(|stage| stage.edges.is_empty()) {
        for index in 0..(stages.len() - 1) {
            let target_stage_key = stages[index + 1].stage_key.clone();
            stages[index].edges.push(DeskStageEdgeSpec {
                target_stage_key,
                edge_kind: DeskStageEdgeKind::Flow,
                deliverable_label: String::new(),
                requires_approval: false,
            });
        }
    }

    Ok(FlowBlueprintTopology { stages })
}

fn parse_position(raw: Option<&Value>, index: usize) -> DeskStagePosition {
    let fallback = DeskStagePosition {
        x: index as f64 * 360.0,
        y: 0.0,
    };
    let Some(value) = raw else {
        return fallback;
    };
    let x = value.get("x").and_then(Value::as_f64).unwrap_or(fallback.x);
    let y = value.get("y").and_then(Value::as_f64).unwrap_or(fallback.y);
    DeskStagePosition { x, y }
}

fn normalize_exit_contract(stage_value: &Value) -> Value {
    let mut object = match stage_value.get("exit_contract") {
        Some(Value::Object(map)) => map.clone(),
        Some(Value::Array(items)) => {
            let mut map = serde_json::Map::new();
            map.insert("deliverables".to_string(), Value::Array(items.clone()));
            map
        }
        _ => serde_json::Map::new(),
    };
    if !object.contains_key("requires_user_gate")
        && let Some(gate) = stage_value
            .get("requires_user_gate")
            .and_then(Value::as_bool)
    {
        object.insert("requires_user_gate".to_string(), Value::Bool(gate));
    }
    Value::Object(object)
}

fn parse_edges(raw: Option<&Value>) -> Vec<DeskStageEdgeSpec> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut edges = Vec::new();
    for item in items {
        let Some(target_stage_key) = item
            .get("target_stage_key")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(edge_kind) = item
            .get("edge_kind")
            .and_then(Value::as_str)
            .and_then(DeskStageEdgeKind::parse)
        else {
            continue;
        };
        let deliverable_label = item
            .get("deliverable_label")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        let requires_approval = item
            .get("requires_approval")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        edges.push(DeskStageEdgeSpec {
            target_stage_key: target_stage_key.to_string(),
            edge_kind,
            deliverable_label,
            requires_approval,
        });
    }
    edges
}

/// Resolves a `flow_blueprint` asset reference into its parsed topology.
///
/// Resolution order: the registered `asset_packages` row wins (so locally synced
/// overrides beat builtins); the canonical `quant-analysis` default additionally
/// falls back to the compile-time embedded manifest so a fresh database can
/// instantiate the default topology before any asset sync has run.
pub async fn resolve_flow_blueprint_topology(
    pool: &SqlitePool,
    blueprint_ref: &str,
) -> Result<Option<FlowBlueprintTopology>, CollaborationError> {
    let blueprint_ref = blueprint_ref.trim();
    if blueprint_ref.is_empty() {
        return Ok(None);
    }

    let manifest_json: Option<String> = sqlx::query_scalar(
        "SELECT manifest_json FROM asset_packages WHERE id = ? AND kind = ? LIMIT 1",
    )
    .bind(blueprint_ref)
    .bind(AssetKind::FlowBlueprint.as_str())
    .fetch_optional(pool)
    .await
    .map_err(|err| CollaborationError::new("database_error", err.to_string()))?;

    let manifest = match manifest_json {
        Some(manifest) => Some(manifest),
        None if blueprint_ref == DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF => {
            Some(QUANT_ANALYSIS_FLOW_BLUEPRINT_MANIFEST.to_string())
        }
        None => None,
    };

    let Some(manifest) = manifest else {
        return Ok(None);
    };
    let topology = parse_flow_blueprint_topology(&manifest).map_err(|err| {
        CollaborationError::new(
            "invalid_argument",
            format!("flow blueprint '{blueprint_ref}' is invalid: {err}"),
        )
    })?;
    Ok(Some(topology))
}
