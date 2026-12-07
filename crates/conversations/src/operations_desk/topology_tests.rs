//! Iteration I5 tests: desk topology migration, `ops_desk.topology.get` projection,
//! `ops_desk.run.create` instantiation, Gantt aggregation, and project isolation.

use std::str::FromStr;

use api_types::{
    AssignmentClaimState, DeskStageEdgeKind, DeskStageStatus, OfficeTopologySnapshot,
    WorkItemArtifactSourceKind, WorkItemStatus,
};
use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};
use uuid::Uuid;

use super::*;
use crate::collaboration::test_support::setup_pool;

const I4_MIGRATION_SQL: &str =
    include_str!("../../../db/migrations/20261205010000_operations_desk.sql");
const I5_MIGRATION_SQL: &str =
    include_str!("../../../db/migrations/20261205020000_desk_topology.sql");
const I5_ALIGN_MIGRATION_SQL: &str =
    include_str!("../../../db/migrations/20261207010000_align_work_talk_and_project_archive.sql");

async fn raw_memory_pool() -> SqlitePool {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")
        .expect("sqlite options")
        .foreign_keys(false);
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .expect("connect memory db")
}

async fn seed_project(pool: &SqlitePool, project_id: Uuid, name: &str) {
    sqlx::query("INSERT OR IGNORE INTO projects (id, name) VALUES (?, ?)")
        .bind(project_id)
        .bind(name)
        .execute(pool)
        .await
        .expect("seed project");
}

async fn seed_member(
    pool: &SqlitePool,
    id: &str,
    name: &str,
    project_id: Option<&str>,
    department: &str,
    write_access: &str,
) {
    sqlx::query(
        "INSERT INTO collaboration_members (
            id, name, role_id, agent, model, created_at, project_id, department, write_access
         ) VALUES (?, ?, 'architect', 'codex', NULL, '2026-12-05T00:00:00Z', ?, ?, ?)",
    )
    .bind(id)
    .bind(name)
    .bind(project_id)
    .bind(department)
    .bind(write_access)
    .execute(pool)
    .await
    .expect("seed member");
}

fn create_work_request(project_id: &str, title: &str) -> CreateWorkRequest {
    CreateWorkRequest {
        project_id: project_id.to_string(),
        title: title.to_string(),
        flow_blueprint_ref: None,
    }
}

async fn run_status_of(service: &OperationsDeskService, project_id: &str) -> WorkItemStatus {
    service
        .get_topology(project_id)
        .await
        .expect("topology")
        .works[0]
        .status
}

/// Performs a single legal state-machine transition on one work item.
async fn transition_item(
    service: &OperationsDeskService,
    work_item_id: &str,
    target_status: WorkItemStatus,
) {
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: work_item_id.to_string(),
            target_status,
            approval_note: None,
        })
        .await
        .expect("transition item");
}

/// Drives one work item to `completed` through the legal state-machine path.
async fn drive_to_completed(service: &OperationsDeskService, work_item_id: &str) {
    loop {
        let item = service
            .get_work_item(work_item_id)
            .await
            .expect("load item");
        let target = match item.status {
            WorkItemStatus::Completed => break,
            WorkItemStatus::Queued => WorkItemStatus::Active,
            WorkItemStatus::Active => WorkItemStatus::PendingApproval,
            WorkItemStatus::PendingApproval => WorkItemStatus::Completed,
            other => panic!("cannot drive '{other:?}' to completed in test"),
        };
        service
            .transition_work_item(TransitionWorkItemRequest {
                work_item_id: work_item_id.to_string(),
                target_status: target,
                approval_note: None,
            })
            .await
            .expect("transition along happy path");
    }
}

// ---------------------------------------------------------------------------
// Migration tests
// ---------------------------------------------------------------------------

#[tokio::test]
async fn migration_applies_to_fresh_database_with_topology_tables_and_gantt_columns() {
    let pool = setup_pool().await;

    for table in ["works", "desk_stages", "talk_work_links"] {
        let found: Option<String> =
            sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
                .bind(table)
                .fetch_optional(&pool)
                .await
                .expect("query sqlite_master");
        assert_eq!(found.as_deref(), Some(table), "missing table {table}");
    }

    for column in [
        "work_id",
        "planned_start_at",
        "planned_end_at",
        "started_at",
        "completed_at",
    ] {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('work_items') WHERE name = ?",
        )
        .bind(column)
        .fetch_one(&pool)
        .await
        .expect("pragma table info");
        assert_eq!(count, 1, "work_items missing column {column}");
    }

    // Nullable work_id accepts both NULL and a concrete work reference.
    sqlx::query("INSERT INTO works (id, project_id, title) VALUES ('work-x', 'proj-x', '标的 A')")
        .execute(&pool)
        .await
        .expect("insert work");
    sqlx::query(
        "INSERT INTO work_items (id, project_id, title, work_id)
         VALUES ('wi-x', 'proj-x', 't', 'work-x')",
    )
    .execute(&pool)
    .await
    .expect("insert work item with work ref");
    let bound: Option<String> =
        sqlx::query_scalar("SELECT work_id FROM work_items WHERE id = 'wi-x'")
            .fetch_one(&pool)
            .await
            .expect("read work_id");
    assert_eq!(bound.as_deref(), Some("work-x"));

    // An I4-shaped row (NULL in every new column) keeps working through the
    // pre-I5 service surface on the fully migrated schema.
    sqlx::query(
        "INSERT INTO work_items (id, project_id, title, summary, status, created_by)
         VALUES ('wi-i4-shape', 'proj-x', 'I4 风格任务单', '', 'queued', 'user')",
    )
    .execute(&pool)
    .await
    .expect("insert I4-shaped work item");
    let service = OperationsDeskService::new(pool.clone());
    let view = service
        .get_work_item("wi-i4-shape")
        .await
        .expect("I4-shaped work item loads through service");
    assert_eq!(view.status, WorkItemStatus::Queued);
    let timing: (Option<String>, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT work_id, started_at, completed_at FROM work_items WHERE id = 'wi-i4-shape'",
    )
    .fetch_one(&pool)
    .await
    .expect("read timing columns");
    assert_eq!(timing, (None, None, None));
}

#[tokio::test]
async fn migration_applies_on_i4_state_db_and_existing_rows_keep_working() {
    let pool = raw_memory_pool().await;

    // Minimal projects table so the I5-align migration can add `archived_at`.
    sqlx::query("CREATE TABLE projects (id BLOB PRIMARY KEY, name TEXT NOT NULL)")
        .execute(&pool)
        .await
        .expect("seed projects table");

    // Bring the database to the exact I4 operations-desk state first.
    sqlx::raw_sql(I4_MIGRATION_SQL)
        .execute(&pool)
        .await
        .expect("apply I4 migration");
    sqlx::query(
        "INSERT INTO work_items (id, project_id, title, summary, status, created_by)
         VALUES ('wi-legacy', 'proj-i4', 'I4 时代任务单', '', 'queued', 'user')",
    )
    .execute(&pool)
    .await
    .expect("insert I4-era work item");
    sqlx::query(
        "INSERT INTO work_item_assignments (id, work_item_id, member_id, conversation_id)
         VALUES ('assign-i4', 'wi-legacy', 'bot-1', 'legacy-agent-sess')",
    )
    .execute(&pool)
    .await
    .expect("insert I4-era assignment");

    // Applying the I5 migration on top must succeed and preserve the row.
    sqlx::raw_sql(I5_MIGRATION_SQL)
        .execute(&pool)
        .await
        .expect("apply I5 migration on I4 state");
    sqlx::query(
        "INSERT INTO desk_runs (id, project_id, run_label)
         VALUES ('run-pre-align', 'proj-i4', '升级前业务实例')",
    )
    .execute(&pool)
    .await
    .expect("insert pre-align desk_run");

    // Applying the I5-align migration must preserve existing rows under renamed tables/columns.
    sqlx::raw_sql(I5_ALIGN_MIGRATION_SQL)
        .execute(&pool)
        .await
        .expect("apply I5-align migration on I5 state");

    let (title, work_id, started_at): (String, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT title, work_id, started_at FROM work_items WHERE id = 'wi-legacy'",
    )
    .fetch_one(&pool)
    .await
    .expect("read I4-era row after migration");
    assert_eq!(title, "I4 时代任务单");
    assert_eq!(work_id, None, "I4-era rows keep NULL work_id");
    assert_eq!(started_at, None, "I4-era rows keep NULL started_at");

    let migrated_work_title: String =
        sqlx::query_scalar("SELECT title FROM works WHERE id = 'run-pre-align'")
            .fetch_one(&pool)
            .await
            .expect("read migrated work title");
    assert_eq!(migrated_work_title, "升级前业务实例");

    let (sess, task): (Option<String>, Option<String>) = sqlx::query_as(
        "SELECT agent_session_id, agent_task_id FROM work_item_assignments WHERE id = 'assign-i4'",
    )
    .fetch_one(&pool)
    .await
    .expect("read migrated assignment columns");
    assert_eq!(sess.as_deref(), Some("legacy-agent-sess"));
    assert_eq!(task, None);

    // desk_stages enforces the locked status values and the (project_id, stage_key) uniqueness.
    sqlx::query(
        "INSERT INTO desk_stages (id, project_id, stage_key, name) VALUES ('st-1', 'proj-i4', 'alpha', '阶段甲')",
    )
    .execute(&pool)
    .await
    .expect("insert valid pending stage");
    let dup = sqlx::query(
        "INSERT INTO desk_stages (id, project_id, stage_key, name) VALUES ('st-2', 'proj-i4', 'alpha', '阶段甲副本')",
    )
    .execute(&pool)
    .await;
    assert!(
        dup.is_err(),
        "duplicate (project_id, stage_key) must be rejected"
    );
    let bad_status = sqlx::query(
        "INSERT INTO desk_stages (id, project_id, stage_key, name, status) VALUES ('st-3', 'proj-i4', 'beta', '阶段乙', 'exploded')",
    )
    .execute(&pool)
    .await;
    assert!(
        bad_status.is_err(),
        "status outside the locked DeskStageStatus set must be rejected"
    );
}

// ---------------------------------------------------------------------------
// run.create instantiation tests
// ---------------------------------------------------------------------------

#[tokio::test]
async fn run_create_instantiates_quant_analysis_topology_with_loop_edge() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let project_id = project_uuid.to_string();

    let result = service
        .create_work(create_work_request(&project_id, "公司 A 量化分析"))
        .await
        .expect("create desk run");

    let topology = result.topology;
    assert_eq!(topology.project_id, project_id);
    assert_eq!(
        topology.flow_blueprint_ref.as_deref(),
        Some("local/flow_blueprint/quant-analysis@1.0.0")
    );

    // Three desks in pipeline order with locked initial status.
    assert_eq!(topology.stages.len(), 3);
    let keys: Vec<&str> = topology
        .stages
        .iter()
        .map(|s| s.stage_key.as_str())
        .collect();
    assert_eq!(
        keys,
        ["data_collection", "macro_micro_analysis", "position_advice"]
    );
    let names: Vec<&str> = topology.stages.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["数据收集组", "宏微观分析组", "持仓建议组"]);
    for stage in &topology.stages {
        assert_eq!(stage.status, DeskStageStatus::Pending);
        assert_eq!(stage.group_space_id, None);
        assert_eq!(stage.pending_artifact_count, 0);
    }

    // Positions round-trip from the blueprint declaration.
    assert_eq!(topology.stages[0].position.x, 0.0);
    assert_eq!(topology.stages[1].position.x, 360.0);
    assert_eq!(topology.stages[2].position.x, 720.0);

    // Exit contracts round-trip with the UserGate flag on the final desk only.
    assert_eq!(
        topology.stages[2].exit_contract["requires_user_gate"],
        serde_json::json!(true)
    );
    assert_eq!(
        topology.stages[0].exit_contract["deliverables"],
        serde_json::json!(["原始数据文件夹"])
    );

    // Two forward flow edges plus the loop feedback edge back to data collection.
    assert_eq!(topology.edges.len(), 3);
    let flow_edges: Vec<_> = topology
        .edges
        .iter()
        .filter(|e| e.edge_kind == DeskStageEdgeKind::Flow)
        .collect();
    assert_eq!(flow_edges.len(), 2);
    assert_eq!(flow_edges[0].source_stage_key, "data_collection");
    assert_eq!(flow_edges[0].target_stage_key, "macro_micro_analysis");
    assert_eq!(flow_edges[0].deliverable_label, "数据文件夹");
    assert_eq!(flow_edges[1].source_stage_key, "macro_micro_analysis");
    assert_eq!(flow_edges[1].target_stage_key, "position_advice");

    let loop_edges: Vec<_> = topology
        .edges
        .iter()
        .filter(|e| e.edge_kind == DeskStageEdgeKind::Loop)
        .collect();
    assert_eq!(
        loop_edges.len(),
        1,
        "the loop feedback edge must be preserved"
    );
    assert_eq!(loop_edges[0].source_stage_key, "position_advice");
    assert_eq!(loop_edges[0].target_stage_key, "data_collection");
    assert_eq!(loop_edges[0].deliverable_label, "数据缺口反馈");

    // Edge ids are deterministic across reads.
    let reread = service
        .get_topology(&project_id)
        .await
        .expect("reread topology");
    let ids_a: Vec<&str> = topology.edges.iter().map(|e| e.id.as_str()).collect();
    let ids_b: Vec<&str> = reread.edges.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(ids_a, ids_b, "edge ids must be deterministic");

    // One run row with one queued work item per stage; no fabricated schedule data.
    assert_eq!(topology.works.len(), 1);
    let run = &topology.works[0];
    assert_eq!(run.id, result.work_id);
    assert_eq!(run.title, "公司 A 量化分析");
    assert_eq!(run.status, WorkItemStatus::Queued);
    assert_eq!(run.bars.len(), 3);
    for bar in &run.bars {
        assert_eq!(bar.status, WorkItemStatus::Queued);
        assert_eq!(bar.planned_start_at, None);
        assert_eq!(bar.planned_end_at, None);
        assert_eq!(bar.started_at, None);
        assert_eq!(bar.completed_at, None);
        assert!(bar.title.ends_with("公司 A 量化分析"));
    }
    assert_eq!(run.bars[0].title, "数据收集组 · 公司 A 量化分析");
}

#[tokio::test]
async fn run_create_second_call_is_idempotent_for_stages_and_creates_independent_run() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let project_id = project_uuid.to_string();

    let first = service
        .create_work(create_work_request(&project_id, "公司 A 量化分析"))
        .await
        .expect("first run");
    let second = service
        .create_work(create_work_request(&project_id, "公司 B 量化分析"))
        .await
        .expect("second run");

    assert_ne!(first.work_id, second.work_id);

    let topology = service.get_topology(&project_id).await.expect("topology");
    assert_eq!(
        topology.stages.len(),
        3,
        "second run.create must not duplicate stages"
    );

    let stage_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM desk_stages WHERE project_id = ?")
            .bind(&project_id)
            .fetch_one(&pool)
            .await
            .expect("count stages");
    assert_eq!(stage_count, 3);
    assert_eq!(topology.edges.len(), 3, "edges must not be duplicated");

    assert_eq!(
        topology.works.len(),
        2,
        "two independent business runs coexist"
    );
    assert_eq!(topology.works[0].title, "公司 A 量化分析");
    assert_eq!(topology.works[1].title, "公司 B 量化分析");
    for run in &topology.works {
        assert_eq!(
            run.bars.len(),
            3,
            "each run gets its own per-stage work items"
        );
    }

    // Work item rows are independent per work (3 stages x 2 works = 6 work-linked items).
    let item_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM work_items WHERE project_id = ? AND work_id IS NOT NULL",
    )
    .bind(&project_id)
    .fetch_one(&pool)
    .await
    .expect("count work items");
    assert_eq!(item_count, 6);
}

#[tokio::test]
async fn run_create_isolates_stages_runs_and_work_items_between_projects() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_a = Uuid::new_v4();
    let project_b = Uuid::new_v4();
    seed_project(&pool, project_a, "quant-analysis").await;
    seed_project(&pool, project_b, "stock-monitor").await;
    let project_a_id = project_a.to_string();
    let project_b_id = project_b.to_string();

    service
        .create_work(create_work_request(&project_a_id, "公司 A 量化分析"))
        .await
        .expect("run for project A");

    let topology_b = service
        .get_topology(&project_b_id)
        .await
        .expect("topology for untouched project B");
    assert!(topology_b.stages.is_empty());
    assert!(topology_b.edges.is_empty());
    assert!(topology_b.works.is_empty());
    assert_eq!(topology_b.flow_blueprint_ref, None);

    service
        .create_work(create_work_request(&project_b_id, "标的 X 监测"))
        .await
        .expect("run for project B");

    let topology_a = service
        .get_topology(&project_a_id)
        .await
        .expect("topology for project A");
    assert_eq!(topology_a.works.len(), 1);
    assert_eq!(topology_a.works[0].title, "公司 A 量化分析");
    assert!(
        topology_a
            .works
            .iter()
            .all(|run| run.title != "标的 X 监测"),
        "project A must never see project B runs"
    );

    let topology_b = service
        .get_topology(&project_b_id)
        .await
        .expect("topology for project B");
    assert_eq!(topology_b.works.len(), 1);
    assert_eq!(topology_b.works[0].title, "标的 X 监测");

    // Stage rows are physically separate per project even though stage keys match.
    let stage_ids_a: Vec<String> = topology_a.stages.iter().map(|s| s.id.clone()).collect();
    let stage_ids_b: Vec<String> = topology_b.stages.iter().map(|s| s.id.clone()).collect();
    assert!(
        stage_ids_a.iter().all(|id| !stage_ids_b.contains(id)),
        "stage rows of different projects must be independent"
    );
}

#[tokio::test]
async fn run_create_rejects_unknown_project_and_blank_run_label() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());

    let unknown = service
        .create_work(create_work_request(&Uuid::new_v4().to_string(), "公司 A"))
        .await
        .expect_err("unknown project must be rejected");
    assert_eq!(unknown.code, "not_found");
    assert!(unknown.message.contains("not found"));

    let non_uuid = service
        .create_work(create_work_request("proj-not-a-uuid", "公司 A"))
        .await
        .expect_err("non-uuid project id can never match a project row");
    assert_eq!(non_uuid.code, "not_found");

    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let blank = service
        .create_work(create_work_request(&project_uuid.to_string(), "   "))
        .await
        .expect_err("blank title must be rejected");
    assert_eq!(blank.code, "invalid_argument");
    assert!(blank.message.contains("title"));

    // Archived projects reject new works with conflict.
    sqlx::query("UPDATE projects SET archived_at = '2026-12-07T00:00:00Z' WHERE id = ?")
        .bind(project_uuid)
        .execute(&pool)
        .await
        .expect("archive project");
    let archived = service
        .create_work(create_work_request(&project_uuid.to_string(), "归档测试"))
        .await
        .expect_err("archived project must reject new work");
    assert_eq!(archived.code, "conflict");

    // Neither rejection may leave partial rows behind.
    let works: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM works")
        .fetch_one(&pool)
        .await
        .expect("count works");
    assert_eq!(works, 0);
}

#[tokio::test]
async fn run_create_rejects_unregistered_explicit_blueprint_and_honors_registered_one() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let project_id = project_uuid.to_string();

    let missing = service
        .create_work(CreateWorkRequest {
            project_id: project_id.clone(),
            title: "公司 A".to_string(),
            flow_blueprint_ref: Some("local/flow_blueprint/does-not-exist@1.0.0".to_string()),
        })
        .await
        .expect_err("unregistered explicit blueprint ref must be rejected");
    assert_eq!(missing.code, "not_found");
    assert!(missing.message.contains("does-not-exist"));

    // Register a tiny custom 2-stage blueprint and instantiate it by explicit ref.
    let custom_manifest = serde_json::json!({
        "schema_version": "1.0",
        "id": "local/flow_blueprint/two-step@1.0.0",
        "kind": "flow_blueprint",
        "title": "两步范式",
        "summary": "测试两步自定义范式",
        "stages": [
            {
                "stage_key": "collect",
                "name": "采集",
                "department": "operations",
                "edges": [
                    {"target_stage_key": "review", "edge_kind": "flow", "deliverable_label": "底稿", "requires_approval": true}
                ]
            },
            {"stage_key": "review", "name": "复核", "department": "review_qa"}
        ]
    });
    sqlx::query(
        "INSERT INTO asset_packages (
            id, kind, namespace, slug, version, title, summary, manifest_json, enabled, digest
         ) VALUES (
            'local/flow_blueprint/two-step@1.0.0', 'flow_blueprint', 'local', 'two-step', '1.0.0',
            '两步范式', '测试', ?, 1, 'digest'
         )",
    )
    .bind(serde_json::to_string(&custom_manifest).expect("serialize manifest"))
    .execute(&pool)
    .await
    .expect("register custom blueprint");

    let created = service
        .create_work(CreateWorkRequest {
            project_id: project_id.clone(),
            title: "公司 C".to_string(),
            flow_blueprint_ref: Some("local/flow_blueprint/two-step@1.0.0".to_string()),
        })
        .await
        .expect("create run from registered custom blueprint");
    assert_eq!(created.topology.stages.len(), 2);
    assert_eq!(created.topology.edges.len(), 1);
    assert_eq!(created.topology.edges[0].deliverable_label, "底稿");
    assert!(created.topology.edges[0].requires_approval);
    assert_eq!(
        created.topology.flow_blueprint_ref.as_deref(),
        Some("local/flow_blueprint/two-step@1.0.0")
    );

    // A stage missing from the blueprint order still gains a sequential flow edge
    // when the blueprint declares no edges at all (ordered stage list = pipeline).
    let linear_manifest = serde_json::json!({
        "schema_version": "1.0",
        "id": "local/flow_blueprint/linear@1.0.0",
        "kind": "flow_blueprint",
        "title": "线性范式",
        "summary": "测试无显式边的顺序范式",
        "stages": [
            {"stage_key": "one", "name": "一"},
            {"stage_key": "two", "name": "二"}
        ]
    });
    let parsed = crate::asset_registry::flow_blueprint::parse_flow_blueprint_topology(
        &serde_json::to_string(&linear_manifest).expect("serialize linear manifest"),
    )
    .expect("parse linear blueprint");
    assert_eq!(parsed.stages.len(), 2);
    assert_eq!(
        parsed.stages[0].edges.len(),
        1,
        "sequential flow edge is synthesized"
    );
    assert_eq!(parsed.stages[0].edges[0].target_stage_key, "two");
    assert_eq!(parsed.stages[0].edges[0].edge_kind, DeskStageEdgeKind::Flow);
}

// ---------------------------------------------------------------------------
// Topology read projection tests
// ---------------------------------------------------------------------------

#[tokio::test]
async fn topology_member_ids_match_blueprint_departments_within_project_only() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let project_id = project_uuid.to_string();
    let other_project = Uuid::new_v4();
    seed_project(&pool, other_project, "stock-monitor").await;

    seed_member(
        &pool,
        "bot-collector",
        "采集员",
        Some(&project_id),
        "research",
        "write_isolated",
    )
    .await;
    seed_member(
        &pool,
        "bot-analyst",
        "分析师",
        Some(&project_id),
        "research",
        "write_isolated",
    )
    .await;
    seed_member(
        &pool,
        "bot-trader",
        "交易员",
        Some(&project_id),
        "management",
        "write_isolated",
    )
    .await;
    seed_member(
        &pool,
        "bot-other-project",
        "他项目成员",
        Some(&other_project.to_string()),
        "research",
        "write_isolated",
    )
    .await;
    seed_member(
        &pool,
        "bot-global",
        "全局成员",
        None,
        "research",
        "read_only",
    )
    .await;

    service
        .create_work(create_work_request(&project_id, "公司 A 量化分析"))
        .await
        .expect("create run");
    let topology = service.get_topology(&project_id).await.expect("topology");

    let by_key = |key: &str| {
        topology
            .stages
            .iter()
            .find(|s| s.stage_key == key)
            .expect("stage exists")
    };
    assert_eq!(
        by_key("data_collection").member_ids,
        vec!["bot-analyst".to_string(), "bot-collector".to_string()],
        "research members fill research desks, ordered by name"
    );
    assert_eq!(
        by_key("macro_micro_analysis").member_ids,
        vec!["bot-analyst".to_string(), "bot-collector".to_string()]
    );
    assert_eq!(
        by_key("position_advice").member_ids,
        vec!["bot-trader".to_string()],
        "management desk only lists management members"
    );
    for stage in &topology.stages {
        assert!(!stage.member_ids.contains(&"bot-other-project".to_string()));
        assert!(
            !stage.member_ids.contains(&"bot-global".to_string()),
            "desk membership is strictly project-scoped"
        );
    }
}

#[tokio::test]
async fn gantt_aggregation_groups_bars_by_stage_with_claims_and_pending_artifacts() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let project_id = project_uuid.to_string();
    seed_member(
        &pool,
        "bot-collector",
        "采集员",
        Some(&project_id),
        "research",
        "write_isolated",
    )
    .await;
    seed_member(
        &pool,
        "bot-analyst",
        "分析师",
        Some(&project_id),
        "research",
        "read_only",
    )
    .await;

    let created = service
        .create_work(create_work_request(&project_id, "公司 A 量化分析"))
        .await
        .expect("create run");
    let topology = created.topology;
    let run = &topology.works[0];

    // Bars are grouped contiguously in stage-topology order.
    let stage_order: Vec<String> = run
        .bars
        .iter()
        .map(|bar| bar.desk_stage_id.clone())
        .collect();
    let expected_order: Vec<String> = topology
        .stages
        .iter()
        .map(|stage| stage.id.clone())
        .collect();
    assert_eq!(
        stage_order, expected_order,
        "bars group by desk_stage_id in stage order"
    );

    let first_bar = &run.bars[0];
    let second_bar = &run.bars[1];

    // Claim two bots on the first bar; one of them releases later and disappears.
    service
        .assign_bot(AssignWorkItemBotRequest {
            work_item_id: first_bar.work_item_id.clone(),
            member_id: "bot-collector".to_string(),
            agent_session_id: None,
            agent_task_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: None,
            auto_activate: true,
        })
        .await
        .expect("assign collector");
    service
        .assign_bot(AssignWorkItemBotRequest {
            work_item_id: first_bar.work_item_id.clone(),
            member_id: "bot-analyst".to_string(),
            agent_session_id: None,
            agent_task_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: None,
            auto_activate: false,
        })
        .await
        .expect("assign analyst");

    // Attach one pending and one approved deliverable to the second bar.
    service
        .add_artifact(AddWorkItemArtifactRequest {
            work_item_id: second_bar.work_item_id.clone(),
            desk_stage_id: None,
            source_kind: WorkItemArtifactSourceKind::Artifact,
            title: "裁决报告草稿".to_string(),
            relative_path: "reports/verdict.md".to_string(),
            source_member_id: None,
        })
        .await
        .expect("add pending artifact");
    sqlx::query(
        "INSERT INTO work_item_artifacts (
            id, work_item_id, source_kind, title, relative_path, approval_state
         ) VALUES ('art-approved', ?, 'file', '已批准附件', 'docs/ok.md', 'approved')",
    )
    .bind(&second_bar.work_item_id)
    .execute(&pool)
    .await
    .expect("insert approved artifact");

    let snapshot: OfficeTopologySnapshot =
        service.get_topology(&project_id).await.expect("topology");
    let run = &snapshot.works[0];
    let bar_one = &run.bars[0];
    assert_eq!(bar_one.claimed_member_ids.len(), 2);
    assert!(
        bar_one
            .claimed_member_ids
            .iter()
            .all(|c| c.claim_state == AssignmentClaimState::Claimed)
    );
    assert!(
        bar_one
            .claimed_member_ids
            .iter()
            .any(|c| c.member_id == "bot-collector")
    );
    assert_eq!(bar_one.status, WorkItemStatus::Active);
    assert!(
        bar_one.started_at.is_some(),
        "auto_activate stamps started_at through the state machine"
    );

    let bar_two = &run.bars[1];
    assert_eq!(
        bar_two.pending_artifact_count, 1,
        "only pending deliverables count toward the badge"
    );

    // The stage-level badge counts pending artifacts through the owning work item.
    let stage_two = snapshot
        .stages
        .iter()
        .find(|s| s.id == bar_two.desk_stage_id)
        .expect("stage of bar two");
    assert_eq!(stage_two.pending_artifact_count, 1);

    // Released claims disappear from the bar.
    service
        .release_bot(&bar_one.work_item_id, "bot-analyst")
        .await
        .expect("release analyst");
    let snapshot = service
        .get_topology(&project_id)
        .await
        .expect("topology after release");
    let bar_one = &snapshot.works[0].bars[0];
    assert_eq!(bar_one.claimed_member_ids.len(), 1);
    assert_eq!(bar_one.claimed_member_ids[0].member_id, "bot-collector");
}

#[test]
fn derive_work_status_surfaces_rework_with_locked_precedence() {
    use super::topology::derive_work_status;

    // Rule 1: any pending_approval wins over everything else.
    assert_eq!(
        derive_work_status(&[WorkItemStatus::Active, WorkItemStatus::PendingApproval]),
        WorkItemStatus::PendingApproval
    );
    assert_eq!(
        derive_work_status(&[
            WorkItemStatus::PendingApproval,
            WorkItemStatus::ChangesRequested
        ]),
        WorkItemStatus::PendingApproval
    );

    // Rule 2: changes_requested outranks active and completed — rework stays visible.
    assert_eq!(
        derive_work_status(&[WorkItemStatus::ChangesRequested, WorkItemStatus::Completed]),
        WorkItemStatus::ChangesRequested
    );
    assert_eq!(
        derive_work_status(&[WorkItemStatus::Active, WorkItemStatus::ChangesRequested]),
        WorkItemStatus::ChangesRequested
    );
    assert_eq!(
        derive_work_status(&[WorkItemStatus::Queued, WorkItemStatus::ChangesRequested]),
        WorkItemStatus::ChangesRequested
    );

    // Rule 3: active outranks queued/completed mixes but loses to rework/approval.
    assert_eq!(
        derive_work_status(&[WorkItemStatus::Completed, WorkItemStatus::Active]),
        WorkItemStatus::Active
    );
    assert_eq!(
        derive_work_status(&[WorkItemStatus::Active, WorkItemStatus::Queued]),
        WorkItemStatus::Active
    );

    // Rule 4: non-empty and all completed/archived yields completed.
    assert_eq!(
        derive_work_status(&[WorkItemStatus::Completed, WorkItemStatus::Archived]),
        WorkItemStatus::Completed
    );
    assert_eq!(
        derive_work_status(&[WorkItemStatus::Archived]),
        WorkItemStatus::Completed
    );

    // Rule 5: everything else — empty runs, queued-only, or completed-but-not-all.
    assert_eq!(derive_work_status(&[]), WorkItemStatus::Queued);
    assert_eq!(
        derive_work_status(&[WorkItemStatus::Queued]),
        WorkItemStatus::Queued
    );
    assert_eq!(
        derive_work_status(&[WorkItemStatus::Completed, WorkItemStatus::Queued]),
        WorkItemStatus::Queued
    );
}

#[test]
fn derive_stage_status_maps_work_items_to_waiting_gate_active_completed_pending() {
    use super::topology::derive_stage_status;

    // Any pending approval blocks the desk behind the human gate.
    assert_eq!(
        derive_stage_status(&[WorkItemStatus::Active, WorkItemStatus::PendingApproval]),
        DeskStageStatus::WaitingGate
    );
    // Changes-requested rework or active execution both mean the desk is live.
    assert_eq!(
        derive_stage_status(&[WorkItemStatus::ChangesRequested, WorkItemStatus::Completed]),
        DeskStageStatus::Active
    );
    assert_eq!(
        derive_stage_status(&[WorkItemStatus::Active]),
        DeskStageStatus::Active
    );
    // Fully delivered stages read completed.
    assert_eq!(
        derive_stage_status(&[WorkItemStatus::Completed, WorkItemStatus::Archived]),
        DeskStageStatus::Completed
    );
    // No items, queued-only, and partial delivery all read pending.
    assert_eq!(derive_stage_status(&[]), DeskStageStatus::Pending);
    assert_eq!(
        derive_stage_status(&[WorkItemStatus::Queued]),
        DeskStageStatus::Pending
    );
    assert_eq!(
        derive_stage_status(&[WorkItemStatus::Completed, WorkItemStatus::Queued]),
        DeskStageStatus::Pending
    );
}

#[tokio::test]
async fn run_status_follows_locked_precedence_through_state_machine() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let project_id = project_uuid.to_string();

    let created = service
        .create_work(create_work_request(&project_id, "公司 A 量化分析"))
        .await
        .expect("create run");
    let bar_ids: Vec<String> = created.topology.works[0]
        .bars
        .iter()
        .map(|bar| bar.work_item_id.clone())
        .collect();

    assert_eq!(
        run_status_of(&service, &project_id).await,
        WorkItemStatus::Queued
    );

    // Activating one bar flips the run to active.
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: bar_ids[0].clone(),
            target_status: WorkItemStatus::Active,
            approval_note: None,
        })
        .await
        .expect("activate first bar");
    assert_eq!(
        run_status_of(&service, &project_id).await,
        WorkItemStatus::Active
    );

    // Moving another bar into pending approval outranks active.
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: bar_ids[1].clone(),
            target_status: WorkItemStatus::Active,
            approval_note: None,
        })
        .await
        .expect("activate second bar");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: bar_ids[1].clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("submit second bar");
    assert_eq!(
        run_status_of(&service, &project_id).await,
        WorkItemStatus::PendingApproval
    );

    // Completing everything lands on completed.
    drive_to_completed(&service, &bar_ids[1]).await;
    drive_to_completed(&service, &bar_ids[0]).await;
    drive_to_completed(&service, &bar_ids[2]).await;
    assert_eq!(
        run_status_of(&service, &project_id).await,
        WorkItemStatus::Completed
    );

    // Gantt timing: started/completed timestamps follow the state machine and
    // completed_at clears again when the boss requests changes on a delivered item.
    let bar_one = service
        .get_work_item(&bar_ids[0])
        .await
        .expect("load bar one");
    assert_eq!(bar_one.status, WorkItemStatus::Completed);
    let completed_row: (Option<String>, Option<String>) =
        sqlx::query_as("SELECT started_at, completed_at FROM work_items WHERE id = ?")
            .bind(&bar_ids[0])
            .fetch_one(&pool)
            .await
            .expect("read timing columns");
    assert!(completed_row.0.is_some(), "activation stamps started_at");
    assert!(completed_row.1.is_some(), "completion stamps completed_at");

    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: bar_ids[0].clone(),
            target_status: WorkItemStatus::ChangesRequested,
            approval_note: Some("补充压力测试".to_string()),
        })
        .await
        .expect("request changes on completed bar");
    let cleared: Option<String> =
        sqlx::query_scalar("SELECT completed_at FROM work_items WHERE id = ?")
            .bind(&bar_ids[0])
            .fetch_one(&pool)
            .await
            .expect("read completed_at");
    assert_eq!(cleared, None, "changes requested clears completed_at");
    assert_eq!(
        run_status_of(&service, &project_id).await,
        WorkItemStatus::ChangesRequested,
        "boss-requested rework must surface on the run instead of hiding behind queued"
    );
}

#[tokio::test]
async fn topology_get_returns_empty_snapshot_for_project_without_topology() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let topology = service
        .get_topology(&Uuid::new_v4().to_string())
        .await
        .expect("empty topology is a valid read");
    assert!(topology.stages.is_empty());
    assert!(topology.edges.is_empty());
    assert!(topology.works.is_empty());
    assert_eq!(topology.flow_blueprint_ref, None);
}

#[tokio::test]
async fn run_create_honors_project_context_blueprint_binding() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let project_id = project_uuid.to_string();

    sqlx::query("INSERT INTO project_contexts (project_id, flow_blueprint_ref) VALUES (?, ?)")
        .bind(&project_id)
        .bind("local/flow_blueprint/quant-multi-model-dev@1.0.0")
        .execute(&pool)
        .await
        .expect("bind project blueprint");

    // The multi-model-dev blueprint is not registered in asset_packages here, so
    // resolution must fail loudly rather than silently falling back to the default.
    let err = service
        .create_work(create_work_request(&project_id, "公司 A"))
        .await
        .expect_err("unregistered project-context blueprint must surface");
    assert_eq!(err.code, "not_found");

    // Registering the manifest makes the project-context binding resolvable.
    let manifest = include_str!(
        "../../../../assets/firm-packages/flow-blueprints/quant-multi-model-dev/asset.json"
    );
    sqlx::query(
        "INSERT INTO asset_packages (
            id, kind, namespace, slug, version, title, summary, manifest_json, enabled, digest
         ) VALUES (
            'local/flow_blueprint/quant-multi-model-dev@1.0.0', 'flow_blueprint', 'local',
            'quant-multi-model-dev', '1.0.0', '多模型研发范式', '测试', ?, 1, 'digest'
         )",
    )
    .bind(manifest)
    .execute(&pool)
    .await
    .expect("register multi-model-dev blueprint");

    let created = service
        .create_work(create_work_request(&project_id, "公司 A"))
        .await
        .expect("run from project-context blueprint");
    assert_eq!(
        created.topology.flow_blueprint_ref.as_deref(),
        Some("local/flow_blueprint/quant-multi-model-dev@1.0.0")
    );
    assert_eq!(created.topology.stages.len(), 4);
    // The edgeless stage list gains a synthesized sequential flow chain.
    assert_eq!(created.topology.edges.len(), 3);
    assert!(
        created
            .topology
            .edges
            .iter()
            .all(|e| e.edge_kind == DeskStageEdgeKind::Flow)
    );
}

#[tokio::test]
async fn stage_status_is_derived_live_from_work_items_across_all_runs() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let project_id = project_uuid.to_string();

    let created = service
        .create_work(create_work_request(&project_id, "公司 A 量化分析"))
        .await
        .expect("create run");
    let stage_of = |key: &str| {
        created
            .topology
            .stages
            .iter()
            .find(|stage| stage.stage_key == key)
            .expect("stage exists")
            .id
            .clone()
    };
    let bar_at = |stage_id: &str| {
        created.topology.works[0]
            .bars
            .iter()
            .find(|bar| bar.desk_stage_id == stage_id)
            .expect("bar at stage")
            .work_item_id
            .clone()
    };
    let data_collection = stage_of("data_collection");
    let macro_analysis = stage_of("macro_micro_analysis");
    let position_advice = stage_of("position_advice");

    // data_collection -> pending_approval (must pass through active first).
    let item_gate = bar_at(&data_collection);
    transition_item(&service, &item_gate, WorkItemStatus::Active).await;
    transition_item(&service, &item_gate, WorkItemStatus::PendingApproval).await;
    // macro_micro_analysis -> active.
    let item_active = bar_at(&macro_analysis);
    transition_item(&service, &item_active, WorkItemStatus::Active).await;
    // position_advice -> completed.
    let item_done = bar_at(&position_advice);
    drive_to_completed(&service, &item_done).await;

    // A stage row with no work items at all stays pending.
    sqlx::query(
        "INSERT INTO desk_stages (
            id, project_id, stage_key, name, status, edges_json, sort_order, created_at, updated_at
         ) VALUES ('stage-idle', ?, 'idle_desk', '空闲 Desk', 'pending', '[]', 99, '2026-12-05T00:00:00Z', '2026-12-05T00:00:00Z')",
    )
    .bind(&project_id)
    .execute(&pool)
    .await
    .expect("insert idle stage");

    let topology = service.get_topology(&project_id).await.expect("topology");
    let status_of = |stage_id: &str| {
        topology
            .stages
            .iter()
            .find(|stage| stage.id == stage_id)
            .expect("stage in snapshot")
            .status
    };
    assert_eq!(
        status_of(&data_collection),
        DeskStageStatus::WaitingGate,
        "pending approval item puts the desk behind the human gate"
    );
    assert_eq!(
        status_of(&macro_analysis),
        DeskStageStatus::Active,
        "active item makes the desk live"
    );
    assert_eq!(
        status_of(&position_advice),
        DeskStageStatus::Completed,
        "fully delivered desk reads completed"
    );
    assert_eq!(
        status_of("stage-idle"),
        DeskStageStatus::Pending,
        "desk without any work items stays pending"
    );

    // Cross-run aggregation: a second independent run's queued items must not drag
    // the delivered desk away from completed while its first-run item stays archived-free.
    let second = service
        .create_work(create_work_request(&project_id, "公司 B 量化分析"))
        .await
        .expect("create second run");
    assert_eq!(second.topology.works.len(), 2);
    let topology = service.get_topology(&project_id).await.expect("topology");
    let advice_status = topology
        .stages
        .iter()
        .find(|stage| stage.id == position_advice)
        .expect("stage in snapshot")
        .status;
    assert_eq!(
        advice_status,
        DeskStageStatus::Pending,
        "second run adds queued items at the desk, so not-all-completed yields pending"
    );

    // Rework in ANY run activates the desk even when other items already delivered.
    let second_advice_item = second.topology.works[1]
        .bars
        .iter()
        .find(|bar| bar.desk_stage_id == position_advice)
        .expect("second run bar")
        .work_item_id
        .clone();
    transition_item(&service, &second_advice_item, WorkItemStatus::Active).await;
    let topology = service.get_topology(&project_id).await.expect("topology");
    let advice_status = topology
        .stages
        .iter()
        .find(|stage| stage.id == position_advice)
        .expect("stage in snapshot")
        .status;
    assert_eq!(
        advice_status,
        DeskStageStatus::Active,
        "work items from every run of the project feed the same desk derivation"
    );
}

#[tokio::test]
async fn stage_status_snapshot_ignores_the_stored_status_column() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let project_id = project_uuid.to_string();

    let created = service
        .create_work(create_work_request(&project_id, "公司 A 量化分析"))
        .await
        .expect("create run");
    let stage_ids: Vec<String> = created
        .topology
        .stages
        .iter()
        .map(|stage| stage.id.clone())
        .collect();

    // Corrupt the stored column deliberately: 'blocked' is a legal stored value but
    // must never leak into the snapshot because I5 derives live status instead.
    sqlx::query("UPDATE desk_stages SET status = 'blocked' WHERE project_id = ?")
        .bind(&project_id)
        .execute(&pool)
        .await
        .expect("force stored status to blocked");

    let topology = service.get_topology(&project_id).await.expect("topology");
    assert_eq!(topology.stages.len(), 3);
    for stage in &topology.stages {
        assert_ne!(
            stage.status,
            DeskStageStatus::Blocked,
            "stored 'blocked' must never surface in the snapshot"
        );
        assert_eq!(
            stage.status,
            DeskStageStatus::Pending,
            "queued-only items derive pending regardless of the stored column"
        );
    }
    assert!(
        stage_ids
            .iter()
            .all(|id| topology.stages.iter().any(|s| &s.id == id)),
        "stage identity is unaffected by the derivation change"
    );
}

#[tokio::test]
async fn topology_pending_artifact_count_ignores_archived_work_items() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    seed_project(&pool, project_uuid, "quant-analysis").await;
    let project_id = project_uuid.to_string();

    let created = service
        .create_work(create_work_request(&project_id, "公司 A 量化分析"))
        .await
        .expect("create run");
    let first_stage_id = created.topology.stages[0].id.clone();
    let first_item_id = created.topology.works[0].bars[0].work_item_id.clone();

    service
        .add_artifact(AddWorkItemArtifactRequest {
            work_item_id: first_item_id.clone(),
            desk_stage_id: Some(first_stage_id.clone()),
            source_kind: WorkItemArtifactSourceKind::Artifact,
            title: "数据文件夹".to_string(),
            relative_path: "data/raw".to_string(),
            source_member_id: None,
        })
        .await
        .expect("add pending artifact");

    let before_archive = service.get_topology(&project_id).await.expect("topology");
    assert_eq!(before_archive.stages[0].pending_artifact_count, 1);

    // Archiving the work item must drop its pending artifact from the active stage badge.
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: first_item_id,
            target_status: WorkItemStatus::Archived,
            approval_note: None,
        })
        .await
        .expect("archive work item");

    let after_archive = service.get_topology(&project_id).await.expect("topology");
    assert_eq!(after_archive.stages[0].pending_artifact_count, 0);
    assert_eq!(after_archive.works[0].bars[0].pending_artifact_count, 0);

    // Even if a legacy/raw pending artifact row sits on a completed item, both
    // stage and Gantt bar pending counts exclude completed items.
    let second_item_id = created.topology.works[0].bars[1].work_item_id.clone();
    sqlx::query("UPDATE work_items SET status = 'completed' WHERE id = ?")
        .bind(&second_item_id)
        .execute(&pool)
        .await
        .expect("mark second item completed");
    sqlx::query(
        "INSERT INTO work_item_artifacts (id, work_item_id, desk_stage_id, source_kind, title, relative_path, approval_state)
         VALUES ('raw-pending-completed', ?, ?, 'artifact', 'stale', 'docs/stale.md', 'pending')",
    )
    .bind(&second_item_id)
    .bind(&created.topology.stages[1].id)
    .execute(&pool)
    .await
    .expect("seed raw pending artifact on completed item");

    let after_completed = service.get_topology(&project_id).await.expect("topology");
    assert_eq!(after_completed.stages[1].pending_artifact_count, 0);
    assert_eq!(after_completed.works[0].bars[1].pending_artifact_count, 0);
}
