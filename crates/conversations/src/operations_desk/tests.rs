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
            conversation_id: None,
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
            conversation_id: None,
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
            conversation_id: Some("conv-rev-1".to_string()),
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
            conversation_id: None,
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
            conversation_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: None,
            auto_activate: true,
        }),
        service.assign_bot(AssignWorkItemBotRequest {
            work_item_id: item.id.clone(),
            member_id: "bot-global".to_string(),
            conversation_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: None,
            auto_activate: false,
        }),
        service.assign_bot(AssignWorkItemBotRequest {
            work_item_id: item.id.clone(),
            member_id: "bot-b".to_string(),
            conversation_id: None,
            workspace_id: None,
            override_skills: vec![],
            override_mcps: vec![],
            write_access: None,
            auto_activate: false,
        })
    );
    assert!(res_a.is_ok());
    assert!(res_global.is_ok());
    assert_eq!(res_cross.expect_err("cross-project assign").code, "invalid_argument");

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
