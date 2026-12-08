use super::*;
use crate::collaboration::test_support::{create_session, setup_pool};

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

async fn seed_project_workspace_session(
    pool: &SqlitePool,
    project_id: Uuid,
    workspace_id: Uuid,
    session_id: Uuid,
    name: &str,
    status: &str,
) {
    sqlx::query("INSERT OR IGNORE INTO projects (id, name) VALUES (?, ?)")
        .bind(project_id)
        .bind("Legacy Project")
        .execute(pool)
        .await
        .expect("insert project");
    sqlx::query(
        "INSERT OR IGNORE INTO workspaces (id, project_id, task_id, branch)
         VALUES (?, ?, ?, 'main')",
    )
    .bind(workspace_id)
    .bind(project_id)
    .bind(Uuid::new_v4())
    .execute(pool)
    .await
    .expect("insert workspace");

    create_session(pool, session_id, workspace_id, Some(name)).await;
    sqlx::query("UPDATE sessions SET status = ? WHERE id = ?")
        .bind(status)
        .bind(session_id)
        .execute(pool)
        .await
        .expect("update session status");
}

#[test]
fn work_item_state_machine_enforces_valid_and_invalid_transitions() {
    use WorkItemStatus::*;

    // Happy & loop paths
    assert!(validate_work_item_transition(Queued, Active).is_ok());
    assert!(validate_work_item_transition(Active, PendingApproval).is_ok());
    assert!(validate_work_item_transition(PendingApproval, ChangesRequested).is_ok());
    assert!(validate_work_item_transition(ChangesRequested, Active).is_ok());
    assert!(validate_work_item_transition(PendingApproval, Completed).is_ok());
    assert!(validate_work_item_transition(Completed, Archived).is_ok());
    assert!(validate_work_item_transition(Archived, Queued).is_ok());

    // Illegal skips & no-ops
    for (from, to) in [
        (Queued, Queued),
        (Queued, PendingApproval),
        (Queued, Completed),
        (Active, Completed),
        (PendingApproval, Active),
        (Completed, Active),
        (Archived, Active),
        (Archived, Completed),
    ] {
        assert!(
            validate_work_item_transition(from, to).is_err(),
            "expected {from:?} -> {to:?} to be rejected"
        );
    }
}

#[tokio::test]
async fn create_assign_concurrent_bots_and_full_approval_loop() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_id = Uuid::new_v4().to_string();

    seed_member(
        &pool,
        "bot-dev",
        "研发工程师",
        Some(&project_id),
        "engineering",
        "write_isolated",
    )
    .await;
    seed_member(
        &pool,
        "bot-rev",
        "独立审查员",
        Some(&project_id),
        "review_qa",
        "read_only",
    )
    .await;

    // 1. Create queued item with initial Bot
    let item = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_id.clone(),
            title: "重构风控审计流水线".to_string(),
            summary: "拆解因子回测防未来函数审计".to_string(),
            desk_stage_id: None,
            created_by: Some("boss".to_string()),
            initial_member_ids: vec!["bot-dev".to_string()],
            auto_activate: false,
        })
        .await
        .expect("create work_item");
    assert_eq!(item.status, WorkItemStatus::Queued);
    assert_eq!(item.desk_stage_id, None);
    assert_eq!(item.assignments.len(), 1);
    assert_eq!(item.assignments[0].member_id, "bot-dev");
    assert_eq!(item.assignments[0].write_access, WriteAccess::WriteIsolated);

    // Duplicate claim by same Bot returns conflict.
    let dup = service
        .assign_bot(AssignWorkItemBotRequest {
            work_item_id: item.id.clone(),
            member_id: "bot-dev".to_string(),
            agent_session_id: None,
            agent_task_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: None,
            auto_activate: false,
        })
        .await
        .expect_err("duplicate claim must conflict");
    assert_eq!(dup.code, "conflict");

    // 2. Read-only escalation guard: read_only Bot cannot be given write_isolated override.
    let escalate = service
        .assign_bot(AssignWorkItemBotRequest {
            work_item_id: item.id.clone(),
            member_id: "bot-rev".to_string(),
            agent_session_id: None,
            agent_task_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: Some(WriteAccess::WriteIsolated),
            auto_activate: false,
        })
        .await
        .expect_err("cannot escalate read_only bot");
    assert_eq!(escalate.code, "invalid_argument");

    // Assigning read_only Bot without explicit override inherits read_only + supports concurrent assignment!
    let item = service
        .assign_bot(AssignWorkItemBotRequest {
            work_item_id: item.id.clone(),
            member_id: "bot-rev".to_string(),
            agent_session_id: Some("agent-sess-rev-1".to_string()),
            agent_task_id: Some("agent-task-rev-1".to_string()),
            workspace_id: None,
            override_skills: vec!["local/skill/factor-audit@1.0.0".to_string()],
            override_mcps: vec!["readonly-market-research".to_string()],
            write_access: None,
            auto_activate: true,
        })
        .await
        .expect("assign concurrent reviewer");
    assert_eq!(item.status, WorkItemStatus::Active);
    assert_eq!(item.assignments.len(), 2);
    let rev_assign = item
        .assignments
        .iter()
        .find(|a| a.member_id == "bot-rev")
        .expect("reviewer assignment");
    assert_eq!(rev_assign.write_access, WriteAccess::ReadOnly);
    assert_eq!(
        rev_assign.agent_session_id.as_deref(),
        Some("agent-sess-rev-1")
    );
    assert_eq!(
        rev_assign.agent_task_id.as_deref(),
        Some("agent-task-rev-1")
    );
    assert_eq!(
        rev_assign.override_skills,
        vec!["local/skill/factor-audit@1.0.0".to_string()]
    );

    // 3. Register deliverables across multiple source kinds; block absolute/traversal paths.
    assert!(
        service
            .add_artifact(AddWorkItemArtifactRequest {
                work_item_id: item.id.clone(),
                desk_stage_id: None,
                source_kind: WorkItemArtifactSourceKind::Artifact,
                title: "Bad path".to_string(),
                relative_path: "/etc/passwd".to_string(),
                source_member_id: None,
            })
            .await
            .is_err()
    );
    assert!(
        service
            .add_artifact(AddWorkItemArtifactRequest {
                work_item_id: item.id.clone(),
                desk_stage_id: None,
                source_kind: WorkItemArtifactSourceKind::File,
                title: "Traversal".to_string(),
                relative_path: "../secret.env".to_string(),
                source_member_id: None,
            })
            .await
            .is_err()
    );

    service
        .add_artifact(AddWorkItemArtifactRequest {
            work_item_id: item.id.clone(),
            desk_stage_id: None,
            source_kind: WorkItemArtifactSourceKind::Collection,
            title: "ADR 方案裁决".to_string(),
            relative_path: "docs/arch/ADR-010/02-decision.md".to_string(),
            source_member_id: Some("bot-rev".to_string()),
        })
        .await
        .expect("add collection artifact");
    let item = service
        .add_artifact(AddWorkItemArtifactRequest {
            work_item_id: item.id.clone(),
            desk_stage_id: None,
            source_kind: WorkItemArtifactSourceKind::Diff,
            title: "风控检查补丁".to_string(),
            relative_path: "src/risk/guard.rs".to_string(),
            source_member_id: Some("bot-dev".to_string()),
        })
        .await
        .expect("add diff artifact");
    assert_eq!(item.artifact_summary.total_count, 2);
    assert_eq!(item.artifact_summary.collection_count, 1);
    assert_eq!(item.artifact_summary.diff_count, 1);
    assert_eq!(item.artifact_summary.pending_count, 2);

    // 4. Move to pending_approval -> changes_requested -> active -> pending_approval -> completed
    let item = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("to pending_approval");
    assert_eq!(item.status, WorkItemStatus::PendingApproval);

    let item = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::ChangesRequested,
            approval_note: Some("请补充极端行情压力测试结果".to_string()),
        })
        .await
        .expect("reject with feedback");
    assert_eq!(item.status, WorkItemStatus::ChangesRequested);
    assert_eq!(
        item.approval_note.as_deref(),
        Some("请补充极端行情压力测试结果")
    );

    let item = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::Active,
            approval_note: None,
        })
        .await
        .expect("resume active");
    let item = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("resubmit pending_approval");
    let item = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::Completed,
            approval_note: Some("验收通过，允许合入".to_string()),
        })
        .await
        .expect("approve completed");
    assert_eq!(item.status, WorkItemStatus::Completed);
    assert_eq!(item.artifact_summary.approved_count, 2);
    assert_eq!(item.artifact_summary.pending_count, 0);

    // 5. Release and re-claim Bot works cleanly
    let released = service
        .release_bot(&item.id, "bot-rev")
        .await
        .expect("release bot");
    assert_eq!(released.assignments.len(), 1);

    let reclaimed = service
        .assign_bot(AssignWorkItemBotRequest {
            work_item_id: item.id.clone(),
            member_id: "bot-rev".to_string(),
            agent_session_id: None,
            agent_task_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: None,
            auto_activate: false,
        })
        .await
        .expect("reclaim bot");
    assert_eq!(reclaimed.assignments.len(), 2);
}

#[tokio::test]
async fn enforces_cross_project_bot_isolation_archived_guards_and_concurrent_claims() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_a = Uuid::new_v4().to_string();
    let project_b = Uuid::new_v4().to_string();

    seed_member(
        &pool,
        "bot-a",
        "项目A成员",
        Some(&project_a),
        "engineering",
        "write_isolated",
    )
    .await;
    seed_member(
        &pool,
        "bot-b",
        "项目B成员",
        Some(&project_b),
        "engineering",
        "write_isolated",
    )
    .await;
    seed_member(
        &pool,
        "bot-global",
        "共享成员",
        None,
        "review_qa",
        "read_only",
    )
    .await;

    // 1. Cross-project Bot rejected on create_work_item
    let cross_create = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_a.clone(),
            title: "跨项目污染测试".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: vec!["bot-b".to_string()],
            auto_activate: false,
        })
        .await
        .expect_err("cross-project initial bot must fail");
    assert_eq!(cross_create.code, "invalid_argument");

    // 2. Concurrent multi-Bot claiming via tokio::join! (same-project + global unassigned)
    let item = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_a.clone(),
            title: "并发认领测试".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: vec![],
            auto_activate: false,
        })
        .await
        .expect("create item");

    let (res_a, res_global, res_cross) = tokio::join!(
        service.assign_bot(AssignWorkItemBotRequest {
            work_item_id: item.id.clone(),
            member_id: "bot-a".to_string(),
            agent_session_id: None,
            agent_task_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: None,
            auto_activate: true,
        }),
        service.assign_bot(AssignWorkItemBotRequest {
            work_item_id: item.id.clone(),
            member_id: "bot-global".to_string(),
            agent_session_id: None,
            agent_task_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: None,
            auto_activate: false,
        }),
        service.assign_bot(AssignWorkItemBotRequest {
            work_item_id: item.id.clone(),
            member_id: "bot-b".to_string(),
            agent_session_id: None,
            agent_task_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: None,
            auto_activate: false,
        })
    );
    assert!(res_a.is_ok());
    assert!(res_global.is_ok());
    assert_eq!(
        res_cross.expect_err("cross-project assign").code,
        "invalid_argument"
    );

    // 3. Cross-project source_member_id rejected on add_artifact, while normal colon filename works
    let cross_art = service
        .add_artifact(AddWorkItemArtifactRequest {
            work_item_id: item.id.clone(),
            desk_stage_id: None,
            source_kind: WorkItemArtifactSourceKind::Artifact,
            title: "非法关联产出".to_string(),
            relative_path: "docs/report.md".to_string(),
            source_member_id: Some("bot-b".to_string()),
        })
        .await
        .expect_err("cross-project artifact source member must fail");
    assert_eq!(cross_art.code, "invalid_argument");

    assert!(
        service
            .add_artifact(AddWorkItemArtifactRequest {
                work_item_id: item.id.clone(),
                desk_stage_id: None,
                source_kind: WorkItemArtifactSourceKind::File,
                title: "Colons in filename".to_string(),
                relative_path: "docs/notes:v1.md".to_string(),
                source_member_id: Some("bot-a".to_string()),
            })
            .await
            .is_ok()
    );

    // 4. Archived work item rejects assign_bot and add_artifact until restored
    let archived = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::Archived,
            approval_note: None,
        })
        .await
        .expect("archive item");
    assert_eq!(archived.status, WorkItemStatus::Archived);

    assert_eq!(
        service
            .add_artifact(AddWorkItemArtifactRequest {
                work_item_id: item.id.clone(),
                desk_stage_id: None,
                source_kind: WorkItemArtifactSourceKind::File,
                title: "Archived".to_string(),
                relative_path: "docs/a.md".to_string(),
                source_member_id: None,
            })
            .await
            .expect_err("archived add_artifact must fail")
            .code,
        "invalid_argument"
    );
}

#[tokio::test]
async fn snapshot_projects_legacy_sessions_and_materializes_on_transition() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    let project_id = project_uuid.to_string();
    let workspace_id = Uuid::new_v4();
    let s_review = Uuid::new_v4();
    let s_todo = Uuid::new_v4();
    let s_archived = Uuid::new_v4();

    seed_project_workspace_session(
        &pool,
        project_uuid,
        workspace_id,
        s_review,
        "历史待审批会话",
        "inreview",
    )
    .await;
    seed_project_workspace_session(
        &pool,
        project_uuid,
        workspace_id,
        s_todo,
        "历史待办会话",
        "todo",
    )
    .await;
    seed_project_workspace_session(
        &pool,
        project_uuid,
        workspace_id,
        s_archived,
        "历史归档会话",
        "archived",
    )
    .await;

    // Also create a native queued WorkItem; snapshot must pin pending_approval first!
    let native = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_id.clone(),
            title: "原生任务单".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: vec![],
            auto_activate: false,
        })
        .await
        .expect("create native work item");

    let snap = service
        .get_snapshot(&project_id, false)
        .await
        .expect("get snapshot");
    assert_eq!(snap.pending_approval_count, 1);
    assert_eq!(snap.legacy_session_count, 2); // archived excluded
    assert_eq!(snap.total_count, 3);
    assert_eq!(snap.items[0].title, "历史待审批会话");
    assert_eq!(snap.items[0].status, WorkItemStatus::PendingApproval);
    assert!(snap.items[0].is_legacy_projected);
    assert_eq!(
        snap.items[0].legacy_session_id.as_deref(),
        Some(s_review.to_string().as_str())
    );

    // Transitioning the virtual legacy projection materializes it into `work_items` cleanly!
    let approved = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: snap.items[0].id.clone(),
            target_status: WorkItemStatus::Completed,
            approval_note: Some("兼容会话批准交付".to_string()),
        })
        .await
        .expect("approve legacy session item");
    assert!(!approved.is_legacy_projected);
    assert_eq!(
        approved.legacy_session_id.as_deref(),
        Some(s_review.to_string().as_str())
    );
    assert_eq!(approved.status, WorkItemStatus::Completed);

    // Snapshot no longer duplicates the materialized legacy session.
    let snap_after = service
        .get_snapshot(&project_id, false)
        .await
        .expect("snapshot after");
    assert_eq!(snap_after.pending_approval_count, 0);
    assert_eq!(snap_after.legacy_session_count, 1);
    assert_eq!(snap_after.total_count, 3);
    assert!(snap_after.items.iter().any(|i| i.id == native.id));

    // Legacy `sessions` status stays untouched so Canvas/SessionSlot experiences zero regression.
    let raw_status: String = sqlx::query_scalar("SELECT status FROM sessions WHERE id = ?")
        .bind(s_review)
        .fetch_one(&pool)
        .await
        .expect("read legacy session status");
    assert_eq!(raw_status, "inreview");
}

#[tokio::test]
async fn legacy_projection_hides_private_bootstrap_prompts() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    let workspace_id = Uuid::new_v4();
    let session_id = Uuid::new_v4();

    seed_project_workspace_session(
        &pool,
        project_uuid,
        workspace_id,
        session_id,
        "User → Master",
        "inreview",
    )
    .await;

    sqlx::query("UPDATE sessions SET initial_prompt = ? WHERE id = ?")
        .bind("<dimo-private-bootstrap>\n你刚被设为用户的总管 Bot。\n</dimo-private-bootstrap>")
        .bind(session_id)
        .execute(&pool)
        .await
        .expect("update initial_prompt");

    let snap = service
        .get_snapshot(&project_uuid.to_string(), false)
        .await
        .expect("load snapshot");
    assert_eq!(snap.items.len(), 1);
    assert_eq!(snap.items[0].summary, "");
    assert!(!snap.items[0].summary.contains("dimo-private-bootstrap"));
    assert_eq!(
        legacy_display_summary(
            Some("<dimo-private-bootstrap>\n引导提示词\n</dimo-private-bootstrap>"),
            Some("项目任务描述回退摘要")
        ),
        "项目任务描述回退摘要"
    );
}

#[tokio::test]
async fn legacy_projection_excludes_soft_deleted_sessions() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    let workspace_id = Uuid::new_v4();
    let live_session = Uuid::new_v4();
    let deleted_session = Uuid::new_v4();

    seed_project_workspace_session(
        &pool,
        project_uuid,
        workspace_id,
        live_session,
        "活跃会话",
        "inreview",
    )
    .await;
    seed_project_workspace_session(
        &pool,
        project_uuid,
        workspace_id,
        deleted_session,
        "已删除会话",
        "inreview",
    )
    .await;

    sqlx::query("UPDATE sessions SET deleted_at = datetime('now', 'subsec') WHERE id = ?")
        .bind(deleted_session)
        .execute(&pool)
        .await
        .expect("soft delete session");

    let snap = service
        .get_snapshot(&project_uuid.to_string(), true)
        .await
        .expect("load snapshot");
    assert_eq!(snap.items.len(), 1);
    assert_eq!(snap.pending_approval_count, 1);
    assert_eq!(snap.legacy_session_count, 1);
    assert_eq!(
        snap.items[0].legacy_session_id.as_deref(),
        Some(live_session.to_string().as_str())
    );

    let deleted_virtual_id = format!("{LEGACY_SESSION_WORK_ITEM_PREFIX}{deleted_session}");
    assert_eq!(
        service
            .get_work_item(&deleted_virtual_id)
            .await
            .expect_err("deleted virtual lookup must fail")
            .code,
        "not_found"
    );
    assert_eq!(
        service
            .transition_work_item(TransitionWorkItemRequest {
                work_item_id: deleted_virtual_id,
                target_status: WorkItemStatus::Completed,
                approval_note: None,
            })
            .await
            .expect_err("deleted session must not materialize")
            .code,
        "not_found"
    );
}

#[tokio::test]
async fn member_readonly_lock_and_project_rebind_reconcile_assignments() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let proj_a = Uuid::new_v4().to_string();
    let proj_b = Uuid::new_v4().to_string();

    seed_member(
        &pool,
        "bot-dev",
        "研发",
        Some(&proj_a),
        "engineering",
        "write_isolated",
    )
    .await;

    let item = service
        .create_work_item(CreateWorkItemRequest {
            project_id: proj_a.clone(),
            title: "权限与跨项目隔离复核".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: vec!["bot-dev".to_string()],
            auto_activate: true,
        })
        .await
        .expect("create work item");
    assert_eq!(item.assignments.len(), 1);
    assert_eq!(item.assignments[0].write_access, WriteAccess::WriteIsolated);

    // 1. Locking member read_only via production update_member_profile_with_write_access
    // immediately downgrades active assignment.
    crate::collaboration::update_member_profile_with_write_access(
        &pool,
        "bot-dev",
        crate::collaboration::UpdateMemberProfile::default(),
        Some(WriteAccess::ReadOnly),
    )
    .await
    .expect("lock read_only");
    let after_lock = service
        .get_work_item(&item.id)
        .await
        .expect("reload after lock");
    assert_eq!(after_lock.assignments.len(), 1);
    assert_eq!(
        after_lock.assignments[0].write_access,
        WriteAccess::ReadOnly
    );

    // 1b. Read-side defense-in-depth clamps to read_only even if an assignment row drifted.
    sqlx::query(
        "UPDATE work_item_assignments SET write_access = 'write_isolated' WHERE work_item_id = ?",
    )
    .bind(&item.id)
    .execute(&pool)
    .await
    .expect("simulate stale writable assignment");
    let clamped = service
        .get_work_item(&item.id)
        .await
        .expect("reload clamped assignment");
    assert_eq!(clamped.assignments[0].write_access, WriteAccess::ReadOnly);

    // 2. Rebinding member to proj_b immediately releases active assignments on proj_a.
    crate::collaboration::update_member_profile(
        &pool,
        "bot-dev",
        crate::collaboration::UpdateMemberProfile {
            project_id: Some(Some(proj_b.clone())),
            department: None,
            engine_profile_id: None,
            mounted_domain_packs: None,
            mounted_skills: None,
            mounted_mcps: None,
            memory_enabled: None,
        },
    )
    .await
    .expect("rebind member project");

    let after_rebind = service
        .get_work_item(&item.id)
        .await
        .expect("reload after rebind");
    assert!(
        after_rebind.assignments.is_empty(),
        "rebound bot must no longer remain assigned to old project work item"
    );
    let snap_a = service
        .get_snapshot(&proj_a, false)
        .await
        .expect("snapshot proj_a");
    assert!(snap_a.items[0].assignments.is_empty());

    // 3. Missing member row (raw-deleted member without release) fails closed to read_only.
    seed_member(
        &pool,
        "bot-orphan",
        "待删除",
        Some(&proj_a),
        "engineering",
        "write_isolated",
    )
    .await;
    service
        .assign_bot(AssignWorkItemBotRequest {
            work_item_id: item.id.clone(),
            member_id: "bot-orphan".to_string(),
            agent_session_id: None,
            agent_task_id: None,
            workspace_id: None,
            override_skills: Vec::new(),
            override_mcps: Vec::new(),
            write_access: None,
            auto_activate: false,
        })
        .await
        .expect("assign bot-orphan");
    sqlx::query("DELETE FROM collaboration_members WHERE id = 'bot-orphan'")
        .execute(&pool)
        .await
        .expect("raw delete member");
    let with_orphan = service
        .get_work_item(&item.id)
        .await
        .expect("reload with orphan assignment");
    let orphan_assignment = with_orphan
        .assignments
        .iter()
        .find(|a| a.member_id == "bot-orphan")
        .expect("orphan assignment present");
    assert_eq!(orphan_assignment.write_access, WriteAccess::ReadOnly);
}

#[tokio::test]
async fn completed_items_reject_new_artifacts_and_resubmit_clears_stale_note() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    let project_id = project_uuid.to_string();

    sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'P')")
        .bind(project_uuid)
        .execute(&pool)
        .await
        .expect("insert project");
    let other_project_uuid = Uuid::new_v4();
    sqlx::query("INSERT INTO projects (id, name) VALUES (?, 'Other')")
        .bind(other_project_uuid)
        .execute(&pool)
        .await
        .expect("insert other project");

    // Seed a desk_stage belonging to other_project to test cross-project desk_stage_id rejection.
    let foreign_stage_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO desk_stages (id, project_id, stage_key, name, status, edges_json, position_json, exit_contract_json, created_at, updated_at)
         VALUES (?, ?, 'data_collect', '数据收集', 'pending', '[]', '{}', '{}', '2026-12-05T00:00:00Z', '2026-12-05T00:00:00Z')",
    )
    .bind(&foreign_stage_id)
    .bind(other_project_uuid.to_string())
    .execute(&pool)
    .await
    .expect("insert foreign stage");

    assert_eq!(
        service
            .create_work_item(CreateWorkItemRequest {
                project_id: project_id.clone(),
                title: "非法跨项目 Stage".to_string(),
                summary: String::new(),
                desk_stage_id: Some(foreign_stage_id.clone()),
                created_by: None,
                initial_member_ids: Vec::new(),
                auto_activate: false,
            })
            .await
            .expect_err("foreign desk_stage_id on create must fail")
            .code,
        "invalid_argument"
    );
    assert_eq!(
        service
            .create_work_item(CreateWorkItemRequest {
                project_id: project_id.clone(),
                title: "不存在的 Stage".to_string(),
                summary: String::new(),
                desk_stage_id: Some("nonexistent-stage-id".to_string()),
                created_by: None,
                initial_member_ids: Vec::new(),
                auto_activate: false,
            })
            .await
            .expect_err("nonexistent desk_stage_id on create must fail")
            .code,
        "not_found"
    );

    let item = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_id.clone(),
            title: "交付物门禁测试".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: Vec::new(),
            auto_activate: true,
        })
        .await
        .expect("create item");

    // Active -> PendingApproval -> ChangesRequested (with rejection note)
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("to pending_approval");
    let rejected = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::ChangesRequested,
            approval_note: Some("请补充回测样本外验证".to_string()),
        })
        .await
        .expect("reject");
    assert_eq!(
        rejected.approval_note.as_deref(),
        Some("请补充回测样本外验证")
    );

    // Direct resubmit ChangesRequested -> PendingApproval without note clears stale rejection note.
    let resubmitted = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("resubmit");
    assert_eq!(resubmitted.approval_note, None);

    // Approve to Completed with note; adding a new artifact on a Completed item must be rejected.
    let completed = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::Completed,
            approval_note: Some("同意放行".to_string()),
        })
        .await
        .expect("approve");
    assert_eq!(completed.approval_note.as_deref(), Some("同意放行"));

    assert_eq!(
        service
            .add_artifact(AddWorkItemArtifactRequest {
                work_item_id: item.id.clone(),
                desk_stage_id: None,
                source_kind: WorkItemArtifactSourceKind::Artifact,
                title: "Post-completion artifact".to_string(),
                relative_path: "docs/late.md".to_string(),
                source_member_id: None,
            })
            .await
            .expect_err("completed item must reject new deliverables")
            .code,
        "invalid_argument"
    );

    // Reopening Completed -> ChangesRequested without a note clears the old approval note,
    // and add_artifact rejects a nonexistent desk_stage_id with not_found.
    let reopened = service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item.id.clone(),
            target_status: WorkItemStatus::ChangesRequested,
            approval_note: None,
        })
        .await
        .expect("reopen without note");
    assert_eq!(reopened.approval_note, None);
    assert_eq!(
        service
            .add_artifact(AddWorkItemArtifactRequest {
                work_item_id: item.id.clone(),
                desk_stage_id: Some("nonexistent-stage-id".to_string()),
                source_kind: WorkItemArtifactSourceKind::Artifact,
                title: "Bad stage".to_string(),
                relative_path: "docs/bad.md".to_string(),
                source_member_id: None,
            })
            .await
            .expect_err("nonexistent desk_stage_id on add_artifact must fail")
            .code,
        "not_found"
    );
}

#[tokio::test]
async fn mixed_sqlite_and_rfc3339_timestamps_sort_accurately() {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());
    let project_uuid = Uuid::new_v4();
    let workspace_id = Uuid::new_v4();
    let legacy_session_id = Uuid::new_v4();

    seed_project_workspace_session(
        &pool,
        project_uuid,
        workspace_id,
        legacy_session_id,
        "较新的历史会话",
        "todo",
    )
    .await;
    // SQLite space-separated timestamp at 12:00:00 should sort NEWER than native RFC3339 at 10:00:00.
    sqlx::query("UPDATE sessions SET updated_at = '2026-12-06 12:00:00.000' WHERE id = ?")
        .bind(legacy_session_id)
        .execute(&pool)
        .await
        .expect("set legacy updated_at");

    let native = service
        .create_work_item(CreateWorkItemRequest {
            project_id: project_uuid.to_string(),
            title: "较早的原生任务单".to_string(),
            summary: String::new(),
            desk_stage_id: None,
            created_by: None,
            initial_member_ids: Vec::new(),
            auto_activate: false,
        })
        .await
        .expect("create native item");
    sqlx::query("UPDATE work_items SET updated_at = '2026-12-06T10:00:00.000Z' WHERE id = ?")
        .bind(&native.id)
        .execute(&pool)
        .await
        .expect("set native updated_at");

    let snap = service
        .get_snapshot(&project_uuid.to_string(), false)
        .await
        .expect("load snapshot");
    assert_eq!(snap.items.len(), 2);
    assert_eq!(snap.items[0].title, "较新的历史会话");
    assert_eq!(snap.items[1].title, "较早的原生任务单");
}

#[tokio::test]
async fn cross_project_inbox_aggregates_orders_by_urgency_enriches_work_stage_and_excludes_archived()
 {
    let pool = setup_pool().await;
    let service = OperationsDeskService::new(pool.clone());

    let proj_a = Uuid::new_v4();
    let proj_b = Uuid::new_v4();
    let proj_archived = Uuid::new_v4();
    let proj_hidden = Uuid::new_v4();

    sqlx::query("INSERT INTO projects (id, name) VALUES (?, ?)")
        .bind(proj_a)
        .bind("quant-system")
        .execute(&pool)
        .await
        .expect("seed proj_a");
    sqlx::query("INSERT INTO projects (id, name) VALUES (?, ?)")
        .bind(proj_b)
        .bind("quant-analysis")
        .execute(&pool)
        .await
        .expect("seed proj_b");
    sqlx::query(
        "INSERT INTO projects (id, name, archived_at) VALUES (?, ?, '2026-12-07T00:00:00Z')",
    )
    .bind(proj_archived)
    .bind("archived-project")
    .execute(&pool)
    .await
    .expect("seed proj_archived");
    sqlx::query("INSERT INTO projects (id, name, hidden) VALUES (?, ?, 1)")
        .bind(proj_hidden)
        .bind("hidden-project")
        .execute(&pool)
        .await
        .expect("seed proj_hidden");

    // Seed two real Works (one per active project) so work_id, work_title, desk_stage_key, and
    // desk_stage_name are populated on their WorkItems.
    let work_a = service
        .create_work(CreateWorkRequest {
            project_id: proj_a.to_string(),
            title: "量化系统风控上线".to_string(),
            flow_blueprint_ref: None,
        })
        .await
        .expect("create work A");
    let stage_a = &work_a.topology.stages[0];
    let item_a = &work_a.topology.works[0]
        .bars
        .iter()
        .find(|bar| bar.desk_stage_id == stage_a.id)
        .expect("bar for stage_a")
        .work_item_id;

    let work_b = service
        .create_work(CreateWorkRequest {
            project_id: proj_b.to_string(),
            title: "公司 B 研报分析".to_string(),
            flow_blueprint_ref: None,
        })
        .await
        .expect("create work B");
    let stage_b = &work_b.topology.stages[1];
    let item_b = &work_b.topology.works[0]
        .bars
        .iter()
        .find(|bar| bar.desk_stage_id == stage_b.id)
        .expect("bar for stage_b")
        .work_item_id;

    // Move item_a -> Active -> PendingApproval -> Completed (archive candidate), item_b -> Active -> PendingApproval WITH pending artifact.
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item_a.clone(),
            target_status: WorkItemStatus::Active,
            approval_note: None,
        })
        .await
        .expect("activate item_a");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item_a.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("pending_approval item_a");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item_a.clone(),
            target_status: WorkItemStatus::Completed,
            approval_note: None,
        })
        .await
        .expect("complete item_a");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item_b.clone(),
            target_status: WorkItemStatus::Active,
            approval_note: None,
        })
        .await
        .expect("activate item_b");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item_b.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("pending_approval item_b");
    service
        .add_artifact(AddWorkItemArtifactRequest {
            work_item_id: item_b.clone(),
            desk_stage_id: Some(stage_b.id.clone()),
            source_kind: WorkItemArtifactSourceKind::Artifact,
            title: "公司 B 研报正文".to_string(),
            relative_path: "reports/company-b.md".to_string(),
            source_member_id: None,
        })
        .await
        .expect("add pending artifact on item_b");

    // Second PendingApproval item in proj_a WITHOUT pending artifacts (should sort AFTER item_b).
    let item_a_pending = service
        .create_work_item(CreateWorkItemRequest {
            project_id: proj_a.to_string(),
            title: "风控参数微调确认".to_string(),
            summary: String::new(),
            desk_stage_id: Some(stage_a.id.clone()),
            created_by: None,
            initial_member_ids: Vec::new(),
            auto_activate: true,
        })
        .await
        .expect("create extra item_a");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: item_a_pending.id.clone(),
            target_status: WorkItemStatus::PendingApproval,
            approval_note: None,
        })
        .await
        .expect("pending_approval extra item_a");

    // Creating items directly on archived or hidden projects must fail closed.
    assert_eq!(
        service
            .create_work_item(CreateWorkItemRequest {
                project_id: proj_archived.to_string(),
                title: "已归档项目拒绝新建".to_string(),
                summary: String::new(),
                desk_stage_id: None,
                created_by: None,
                initial_member_ids: Vec::new(),
                auto_activate: true,
            })
            .await
            .expect_err("archived project create_work_item must fail")
            .code,
        "conflict"
    );
    assert_eq!(
        service
            .create_work_item(CreateWorkItemRequest {
                project_id: proj_hidden.to_string(),
                title: "隐藏项目拒绝新建".to_string(),
                summary: String::new(),
                desk_stage_id: None,
                created_by: None,
                initial_member_ids: Vec::new(),
                auto_activate: true,
            })
            .await
            .expect_err("hidden project create_work_item must fail")
            .code,
        "not_found"
    );

    // Pre-existing pending items inside archived or hidden projects must NEVER appear in the inbox.
    sqlx::query(
        "INSERT INTO work_items (id, project_id, title, summary, status, created_by, created_at, updated_at)
         VALUES ('wi-archived-leak', ?, '已归档项目遗留待批', '', 'pending_approval', 'user', '2026-12-08T00:00:00Z', '2026-12-08T00:00:00Z')",
    )
    .bind(proj_archived.to_string())
    .execute(&pool)
    .await
    .expect("seed archived pending row");

    sqlx::query(
        "INSERT INTO work_items (id, project_id, title, summary, status, created_by, created_at, updated_at)
         VALUES ('wi-hidden-leak', ?, '隐藏项目内部单', '', 'pending_approval', 'user', '2026-12-08T00:00:00Z', '2026-12-08T00:00:00Z')",
    )
    .bind(proj_hidden.to_string())
    .execute(&pool)
    .await
    .expect("seed hidden pending row");

    // Legacy `inreview` session whose task belongs to proj_b while workspace belongs to proj_a:
    // union candidate query must surface it in BOTH projects without silent drops.
    let mismatch_task_id = Uuid::new_v4();
    let mismatch_ws_id = Uuid::new_v4();
    let mismatch_session_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO tasks (id, project_id, title, status, created_at, updated_at)
         VALUES (?, ?, '历史任务级待审单', 'inreview', datetime('now'), datetime('now'))",
    )
    .bind(mismatch_task_id)
    .bind(proj_b)
    .execute(&pool)
    .await
    .expect("seed task");
    sqlx::query(
        "INSERT INTO workspaces (id, project_id, task_id, branch)
         VALUES (?, ?, ?, 'main')",
    )
    .bind(mismatch_ws_id)
    .bind(proj_a)
    .bind(mismatch_task_id)
    .execute(&pool)
    .await
    .expect("seed workspace");
    create_session(
        &pool,
        mismatch_session_id,
        mismatch_ws_id,
        Some("遗留待审批会话"),
    )
    .await;
    sqlx::query("UPDATE sessions SET status = 'inreview' WHERE id = ?")
        .bind(mismatch_session_id)
        .execute(&pool)
        .await
        .expect("set inreview status");

    let inbox = service
        .list_cross_project_inbox(None, true)
        .await
        .expect("load cross project inbox");
    assert_eq!(inbox.pending_approval_count, 4);
    assert_eq!(inbox.completed_count, 1);
    assert_eq!(inbox.pending_artifact_count, 1);
    assert_eq!(inbox.total_count, 5);
    assert!(inbox.bots_by_project.contains_key(&proj_a.to_string()));
    assert!(inbox.bots_by_project.contains_key(&proj_b.to_string()));

    // Order: item_b (PendingApproval + 1 pending artifact) first, item_a (Completed) last;
    // legacy inreview projections from both task_project and workspace_project are present.
    assert_eq!(inbox.items[0].work_item.id, *item_b);
    assert_eq!(inbox.items[0].project_name, "quant-analysis");
    assert_eq!(
        inbox.items[0].work_id.as_deref(),
        Some(work_b.work_id.as_str())
    );
    assert_eq!(
        inbox.items[0].work_title.as_deref(),
        Some("公司 B 研报分析")
    );
    assert_eq!(
        inbox.items[0].desk_stage_key.as_deref(),
        Some(stage_b.stage_key.as_str())
    );
    assert_eq!(
        inbox.items[0].desk_stage_name.as_deref(),
        Some(stage_b.name.as_str())
    );
    assert!(inbox.items.iter().any(|entry| {
        entry.work_item.is_legacy_projected
            && entry.work_item.project_id == proj_b.to_string()
            && entry.work_item.status == WorkItemStatus::PendingApproval
    }));

    assert_eq!(inbox.items[4].work_item.id, *item_a);
    assert_eq!(inbox.items[4].project_name, "quant-system");
    assert_eq!(
        inbox.items[4].work_id.as_deref(),
        Some(work_a.work_id.as_str())
    );
    assert_eq!(
        inbox.items[4].work_title.as_deref(),
        Some("量化系统风控上线")
    );

    // Project filter + include_completed=false narrows cleanly without leaking archived projects.
    let only_a_pending = service
        .list_cross_project_inbox(Some(&proj_a.to_string()), false)
        .await
        .expect("filtered inbox");
    assert_eq!(only_a_pending.total_count, 2);
    assert!(
        only_a_pending
            .items
            .iter()
            .any(|entry| entry.work_item.id == item_a_pending.id)
    );

    let archived_direct = service
        .list_cross_project_inbox(Some(&proj_archived.to_string()), true)
        .await
        .expect("archived project direct filter stays empty");
    assert_eq!(archived_direct.total_count, 0);

    // Approving/materializing the legacy session (stored under workspace's proj_a) must
    // deduplicate its virtual ghost across ALL projects (including task's proj_b).
    let legacy_work_item_id = format!("legacy-session:{mismatch_session_id}");
    service
        .transition_work_item(TransitionWorkItemRequest {
            work_item_id: legacy_work_item_id.clone(),
            target_status: WorkItemStatus::Completed,
            approval_note: None,
        })
        .await
        .expect("materialize and complete mismatch legacy session");
    let after_legacy_approve = service
        .list_cross_project_inbox(Some(&proj_b.to_string()), false)
        .await
        .expect("proj_b pending inbox after legacy materialize");
    assert!(
        !after_legacy_approve.items.iter().any(|entry| entry
            .work_item
            .legacy_session_id
            .as_deref()
            == Some(&mismatch_session_id.to_string()))
    );
}
