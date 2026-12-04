use super::*;
use crate::collaboration::test_support::{create_session, setup_pool};

async fn seed_project_workspace(
    pool: &SqlitePool,
    project_id: Uuid,
    workspace_id: Uuid,
    name: &str,
) {
    let prev_fk: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
        .fetch_one(pool)
        .await
        .unwrap_or(0);
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT OR IGNORE INTO projects (id, name) VALUES (?, ?)")
        .bind(project_id)
        .bind(name)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO workspaces (id, project_id, task_id, branch) VALUES (?, ?, ?, 'main')",
    )
    .bind(workspace_id)
    .bind(project_id)
    .bind(Uuid::new_v4())
    .execute(pool)
    .await
    .unwrap();
    if prev_fk != 0 {
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(pool)
            .await
            .unwrap();
    }
}

#[test]
fn five_layer_context_order_is_deterministic_and_keeps_legacy_plain_format_when_empty() {
    let (legacy_layers, legacy_prompt) = assemble_five_layer_context(FiveLayerContextInput {
        role_persona: Some("你是资深代码审查员"),
        desk_context: None,
        department: Department::Custom,
        write_access: WriteAccess::WriteIsolated,
        mounted_domain_packs: &[],
        domain_pack_summaries: &[],
        mounted_skills: &[],
        mounted_mcps: &[],
        project_context: None,
        memory_context: Some("[记忆]\n上次使用 pnpm"),
    });
    assert_eq!(legacy_layers.len(), 5);
    assert_eq!(legacy_prompt, "你是资深代码审查员\n\n[记忆]\n上次使用 pnpm");
    assert!(!legacy_prompt.contains("[Layer "));

    let desk = DeskStageContext {
        stage_key: "arch_review".to_string(),
        stage_name: "架构评审".to_string(),
        instructions: "仅允许只读分析并产出 ADR".to_string(),
        exit_contract: vec!["02-decision.md".to_string()],
    };
    let proj = ProjectContextView {
        project_id: "proj-quant".to_string(),
        flow_blueprint_ref: Some("local/flow_blueprint/multi-model-dev@1.0.0".to_string()),
        mounted_domain_packs: vec!["local/domain_pack/quant-risk-guard@1.0.0".to_string()],
        constitution_paths: vec!["AGENTS.md".to_string(), "docs/arch/INDEX.md".to_string()],
        private_rules_md: "严禁把实盘与回测混跑".to_string(),
        isolated_memory_root: Some("~/.dimo/spaces/quant".to_string()),
        updated_at: None,
    };
    let skills = vec!["arch-council".to_string()];
    let mcps = vec!["quant-market-data".to_string()];

    let (layers, prompt) = assemble_five_layer_context(FiveLayerContextInput {
        role_persona: Some("你是独立架构师"),
        desk_context: Some(&desk),
        department: Department::Architecture,
        write_access: WriteAccess::ReadOnly,
        mounted_domain_packs: &proj.mounted_domain_packs,
        domain_pack_summaries: &[],
        mounted_skills: &skills,
        mounted_mcps: &mcps,
        project_context: Some(&proj),
        memory_context: Some("记住回测基准日为 2024-01-01"),
    });

    assert_eq!(
        layers
            .iter()
            .map(|l| (l.layer, l.exportable))
            .collect::<Vec<_>>(),
        vec![(1, true), (2, true), (3, true), (4, false), (5, false)]
    );
    let p1 = prompt.find("[Layer 1").expect("layer 1");
    let p2 = prompt.find("[Layer 2").expect("layer 2");
    let p3 = prompt.find("[Layer 3").expect("layer 3");
    let p4 = prompt.find("[Layer 4").expect("layer 4");
    let p5 = prompt.find("[Layer 5").expect("layer 5");
    assert!(p1 < p2 && p2 < p3 && p3 < p4 && p4 < p5);
    assert!(prompt.contains("read_only"));
    assert!(prompt.contains("严禁把实盘与回测混跑"));
    assert!(prompt.contains("严禁导出"));
}

#[tokio::test]
async fn project_context_is_strictly_isolated_between_projects_and_invalidates_prompt_cache() {
    let pool = setup_pool().await;
    let project_a = Uuid::new_v4();
    let project_b = Uuid::new_v4();
    let ws_a = Uuid::new_v4();
    let ws_b = Uuid::new_v4();
    let conv_a = Uuid::new_v4();
    let conv_b = Uuid::new_v4();

    seed_project_workspace(&pool, project_a, ws_a, "Quant").await;
    seed_project_workspace(&pool, project_b, ws_b, "Website").await;

    create_session(&pool, conv_a, ws_a, Some("BotA")).await;
    create_session(&pool, conv_b, ws_b, Some("BotB")).await;
    let space_a = create_workspace_space(&pool, ws_a, "Quant群", Uuid::new_v4())
        .await
        .unwrap()
        .space_id;
    let space_b = create_workspace_space(&pool, ws_b, "Web群", Uuid::new_v4())
        .await
        .unwrap()
        .space_id;
    let seat_a = host_add_space_member(&pool, &space_a, conv_a, "量化架构师", Uuid::new_v4())
        .await
        .unwrap();
    let seat_b = host_add_space_member(&pool, &space_b, conv_b, "前端开发", Uuid::new_v4())
        .await
        .unwrap();
    let conv_a_group = Uuid::parse_str(seat_a.conversation_id.as_deref().unwrap()).unwrap();
    let conv_b_group = Uuid::parse_str(seat_b.conversation_id.as_deref().unwrap()).unwrap();

    // Non-canonical uppercase UUID is normalized cleanly to match workspaces.project_id.
    upsert_project_context(
        &pool,
        UpsertProjectContext {
            project_id: project_a.to_string().to_uppercase(),
            constitution_paths: Some(vec!["quant/AGENTS.md".to_string()]),
            private_rules_md: Some("QUANT-ONLY-REDLINE: 严禁实盘下单".to_string()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    upsert_project_context(
        &pool,
        UpsertProjectContext {
            project_id: project_b.to_string(),
            constitution_paths: Some(vec!["web/AGENTS.md".to_string()]),
            private_rules_md: Some("WEB-ONLY-REDLINE: 禁用内联样式".to_string()),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let prompt_a = persona_prompt_text_for_turn(&pool, conv_a_group, None)
        .await
        .unwrap()
        .unwrap();
    let prompt_b = persona_prompt_text_for_turn(&pool, conv_b_group, None)
        .await
        .unwrap()
        .unwrap();

    assert!(prompt_a.contains("QUANT-ONLY-REDLINE"));
    assert!(!prompt_a.contains("WEB-ONLY-REDLINE"));
    assert!(prompt_b.contains("WEB-ONLY-REDLINE"));
    assert!(!prompt_b.contains("QUANT-ONLY-REDLINE"));

    let first_delivery = compose_space_delivery_prompt(
        &pool,
        conv_a_group,
        &space_a,
        1,
        &json!({ "sender": "Person", "recipients": "量化架构师" }),
        "检查策略",
        "检查策略",
    )
    .await
    .unwrap();
    assert!(first_delivery.contains("QUANT-ONLY-REDLINE"));

    let second_delivery = compose_space_delivery_prompt(
        &pool,
        conv_a_group,
        &space_a,
        2,
        &json!({ "sender": "Person", "recipients": "量化架构师" }),
        "继续",
        "继续",
    )
    .await
    .unwrap();
    assert!(!second_delivery.contains("QUANT-ONLY-REDLINE"));

    upsert_project_context(
        &pool,
        UpsertProjectContext {
            project_id: project_a.to_string(),
            private_rules_md: Some("QUANT-UPDATED-RULE-V2".to_string()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let third_delivery = compose_space_delivery_prompt(
        &pool,
        conv_a_group,
        &space_a,
        3,
        &json!({ "sender": "Person", "recipients": "量化架构师" }),
        "再检查一次",
        "再检查一次",
    )
    .await
    .unwrap();
    assert!(third_delivery.contains("QUANT-UPDATED-RULE-V2"));
}

#[tokio::test]
async fn member_profile_update_and_preview_reflect_read_only_lock_and_loadout() {
    let pool = setup_pool().await;
    let project_id = Uuid::new_v4();
    let ws = Uuid::new_v4();
    let conv = Uuid::new_v4();
    seed_project_workspace(&pool, project_id, ws, "Quant").await;
    create_session(&pool, conv, ws, Some("架构师")).await;
    let space = create_workspace_space(&pool, ws, "研发群", Uuid::new_v4())
        .await
        .unwrap()
        .space_id;
    let seat = host_add_space_member(&pool, &space, conv, "架构师", Uuid::new_v4())
        .await
        .unwrap();
    let member_id =
        identity_member_id_for_conversation(&pool, seat.conversation_id.as_deref())
            .await
            .unwrap()
            .expect("identity member id");

    let updated = update_member_profile_with_write_access(
        &pool,
        &member_id,
        UpdateMemberProfile {
            department: Some(Department::Architecture),
            mounted_skills: Some(vec![
                "arch-council".to_string(),
                " arch-council ".to_string(),
                "code-audit".to_string(),
            ]),
            mounted_mcps: Some(vec!["quant-market-data".to_string()]),
            ..Default::default()
        },
        Some(WriteAccess::ReadOnly),
    )
    .await
    .unwrap();

    assert_eq!(updated.department, Department::Architecture);
    assert_eq!(updated.write_access, WriteAccess::ReadOnly);
    assert_eq!(updated.mounted_skills, vec!["arch-council", "code-audit"]);
    assert_eq!(updated.mounted_mcps, vec!["quant-market-data"]);

    let resolved_pid = resolve_project_id_for_workspace(&pool, ws).await.unwrap();
    assert_eq!(resolved_pid, project_id.to_string());
    upsert_project_context(
        &pool,
        UpsertProjectContext {
            project_id: resolved_pid.clone(),
            constitution_paths: Some(vec!["AGENTS.md".to_string()]),
            private_rules_md: Some("只读架构师仅产出 ADR，不写业务代码".to_string()),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    let preview = preview_member_five_layer_context(&pool, &member_id, Some(conv), Some(ws))
        .await
        .unwrap();
    assert_eq!(preview.project_id.as_deref(), Some(resolved_pid.as_str()));
    assert_eq!(preview.department, Department::Architecture);
    assert_eq!(preview.write_access, WriteAccess::ReadOnly);
    assert_eq!(preview.layers.len(), 5);
    assert!(preview.layers[2].content.contains("read_only"));
    assert!(preview.layers[2].content.contains("arch-council"));
    assert!(preview.layers[3].content.contains("AGENTS.md"));
    assert!(!preview.layers[3].exportable);
    assert!(preview.assembled_prompt.contains("[Layer 3"));
    assert!(preview.assembled_prompt.contains("[Layer 4"));
}

#[tokio::test]
async fn delegated_child_inherits_parent_read_only_and_mounted_mcps_allowlist() {
    let pool = setup_pool().await;
    let project_id = Uuid::new_v4();
    let ws = Uuid::new_v4();
    let parent_conv = Uuid::new_v4();
    let child_conv = Uuid::new_v4();
    let grandchild_conv = Uuid::new_v4();

    seed_project_workspace(&pool, project_id, ws, "Quant").await;
    create_session(&pool, parent_conv, ws, Some("只读架构师")).await;
    create_session(&pool, child_conv, ws, Some("子调研")).await;
    create_session(&pool, grandchild_conv, ws, Some("孙调研")).await;

    let space = create_workspace_space(&pool, ws, "架构群", Uuid::new_v4())
        .await
        .unwrap()
        .space_id;
    let seat = host_add_space_member(&pool, &space, parent_conv, "架构师", Uuid::new_v4())
        .await
        .unwrap();
    let parent_group_conv = Uuid::parse_str(seat.conversation_id.as_deref().unwrap()).unwrap();
    let parent_identity_id =
        identity_member_id_for_conversation(&pool, seat.conversation_id.as_deref())
            .await
            .unwrap()
            .expect("parent identity member id");

    update_member_profile_with_write_access(
        &pool,
        &parent_identity_id,
        UpdateMemberProfile {
            department: Some(Department::Architecture),
            mounted_mcps: Some(vec!["quant-market-data".to_string()]),
            ..Default::default()
        },
        Some(WriteAccess::ReadOnly),
    )
    .await
    .unwrap();

    for (p, c) in [
        (parent_group_conv, child_conv),
        (child_conv, grandchild_conv),
    ] {
        sqlx::query(
            "INSERT INTO conversation_relations (id, parent_conversation_id, child_conversation_id, kind, visibility)
             VALUES (?, ?, ?, 'delegation', 'hidden')",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(p.to_string())
        .bind(c.to_string())
        .execute(&pool)
        .await
        .unwrap();
    }

    let child_profile = load_conversation_member_profile(&pool, grandchild_conv)
        .await
        .unwrap()
        .expect("delegated grandchild must inherit parent member profile");
    assert_eq!(child_profile.write_access, WriteAccess::ReadOnly);
    assert_eq!(child_profile.mounted_mcps, vec!["quant-market-data"]);
}

#[tokio::test]
async fn layer5_memory_does_not_leak_across_different_projects() {
    let pool = setup_pool().await;
    let project_a = Uuid::new_v4();
    let project_b = Uuid::new_v4();
    let ws_a = Uuid::new_v4();
    let ws_b = Uuid::new_v4();
    let bot_direct = Uuid::new_v4();

    seed_project_workspace(&pool, project_a, ws_a, "Quant").await;
    seed_project_workspace(&pool, project_b, ws_b, "Website").await;
    create_session(&pool, bot_direct, ws_a, Some("跨项Bot")).await;

    let space_a = create_workspace_space(&pool, ws_a, "Quant群", Uuid::new_v4())
        .await
        .unwrap()
        .space_id;
    let space_b = create_workspace_space(&pool, ws_b, "Web群", Uuid::new_v4())
        .await
        .unwrap()
        .space_id;

    let seat_a = host_add_space_member(&pool, &space_a, bot_direct, "共享Bot", Uuid::new_v4())
        .await
        .unwrap();
    let conv_a = Uuid::parse_str(seat_a.conversation_id.as_deref().unwrap()).unwrap();
    let identity_a =
        identity_member_id_for_conversation(&pool, seat_a.conversation_id.as_deref())
            .await
            .unwrap()
            .expect("identity_a");

    // Bind the exact same Bot identity into a Project B space thread so we prove
    // Layer 5 memory filters out Project A's activity & facts when prompted in Project B.
    let conv_b = Uuid::new_v4();
    create_session(&pool, conv_b, ws_b, Some("共享Bot-Web")).await;
    sqlx::query(
        "INSERT OR IGNORE INTO collaboration_threads
         (id, kind, title, workspace_id, created_at)
         VALUES (?, 'group', 'Web群', ?, '2026-12-04T00:00:00Z')",
    )
    .bind(&space_b)
    .bind(ws_b.to_string())
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO collaboration_thread_members
         (thread_id, member_id, conversation_id, status, joined_at)
         VALUES (?, ?, ?, 'active', '2026-12-04T00:00:00Z')",
    )
    .bind(&space_b)
    .bind(&identity_a)
    .bind(conv_b.to_string())
    .execute(&pool)
    .await
    .unwrap();

    // Seed activity and a global-scoped fact originating from Project A's space
    // (using 'global' scope so thread-scope visibility does not mask the project filter!),
    // plus a positive Project B activity so Project B memory is non-empty.
    sqlx::query(
        "INSERT INTO member_activity (member_id, thread_id, summary, private, created_at)
         VALUES (?, ?, 'SECRET-QUANT-ACTIVITY-ALPHA', 0, '2026-12-04T00:00:00Z'),
                (?, ?, 'PROJECT-B-ACTIVITY-BETA', 0, '2026-12-04T00:01:00Z')",
    )
    .bind(&identity_a)
    .bind(&space_a)
    .bind(&identity_a)
    .bind(&space_b)
    .execute(&pool)
    .await
    .unwrap();
    let created_fact = crate::member_memory::create_fact(
        &pool,
        &identity_a,
        "SECRET-QUANT-FACT-ALPHA",
        &crate::member_memory::FactScope::Global,
        Some(&space_a),
        "test",
    )
    .await
    .unwrap();

    // Project A's conversation sees Project A's memory, and NOT Project B's activity.
    let mem_a = crate::member_memory::memory_context_text(&pool, conv_a, None, 10)
        .await
        .unwrap()
        .unwrap_or_default();
    assert!(mem_a.contains("SECRET-QUANT-ACTIVITY-ALPHA"), "{mem_a}");
    assert!(mem_a.contains("SECRET-QUANT-FACT-ALPHA"), "{mem_a}");
    assert!(!mem_a.contains("PROJECT-B-ACTIVITY-BETA"), "{mem_a}");

    // Project B's conversation sees Project B's activity and must NOT receive Project A's activity or facts!
    let mem_b = crate::member_memory::memory_context_text(&pool, conv_b, None, 10)
        .await
        .unwrap()
        .unwrap_or_default();
    assert!(mem_b.contains("PROJECT-B-ACTIVITY-BETA"), "{mem_b}");
    assert!(!mem_b.contains("SECRET-QUANT-ACTIVITY-ALPHA"), "{mem_b}");
    assert!(!mem_b.contains("SECRET-QUANT-FACT-ALPHA"), "{mem_b}");

    // Disabling `memory_enabled` suppresses Layer 5 memory injection & preview immediately.
    let disabled = update_member_profile(
        &pool,
        &identity_a,
        UpdateMemberProfile {
            memory_enabled: Some(false),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(!disabled.memory_enabled);

    let suppressed = crate::member_memory::memory_context_text(&pool, conv_a, None, 10)
        .await
        .unwrap();
    assert_eq!(suppressed, None, "memory_enabled=false must suppress Layer 5 memory");

    let preview_disabled =
        preview_member_five_layer_context(&pool, &identity_a, Some(conv_a), Some(ws_a))
            .await
            .unwrap();
    assert!(
        preview_disabled.layers[4].content.is_empty(),
        "Layer 5 preview must be empty when memory_enabled=false"
    );

    let reenabled = update_member_profile(
        &pool,
        &identity_a,
        UpdateMemberProfile {
            memory_enabled: Some(true),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(reenabled.memory_enabled);
    let restored = crate::member_memory::memory_context_text(&pool, conv_a, None, 10)
        .await
        .unwrap()
        .unwrap_or_default();
    assert!(restored.contains("SECRET-QUANT-ACTIVITY-ALPHA"), "{restored}");

    let _ = crate::member_memory::delete_fact(&pool, &identity_a, created_fact.id).await;
}

#[tokio::test]
async fn domain_pack_progressive_disclosure_and_token_estimates() {
    let pool = setup_pool().await;
    let project_id = Uuid::new_v4();
    let ws_id = Uuid::new_v4();
    let conv_id = Uuid::new_v4();

    seed_project_workspace(&pool, project_id, ws_id, "QuantI3").await;
    create_session(&pool, conv_id, ws_id, Some("RiskBot")).await;
    let space = create_workspace_space(&pool, ws_id, "QuantI3群", Uuid::new_v4())
        .await
        .unwrap()
        .space_id;
    let seat = host_add_space_member(&pool, &space, conv_id, "风控顾问", Uuid::new_v4())
        .await
        .unwrap();
    let identity_id =
        identity_member_id_for_conversation(&pool, seat.conversation_id.as_deref())
            .await
            .unwrap()
            .expect("identity_id");

    // Mount builtin DomainPack directly on the Bot profile.
    let updated = update_member_profile_with_write_access(
        &pool,
        &identity_id,
        UpdateMemberProfile {
            department: Some(Department::Architecture),
            mounted_domain_packs: Some(vec![
                "local/domain_pack/quant-risk-guard@1.0.0".to_string(),
            ]),
            ..Default::default()
        },
        Some(WriteAccess::ReadOnly),
    )
    .await
    .expect("mount domain pack");
    assert_eq!(
        updated.mounted_domain_packs,
        vec!["local/domain_pack/quant-risk-guard@1.0.0".to_string()]
    );

    let preview = preview_member_five_layer_context(&pool, &identity_id, None, Some(ws_id))
        .await
        .expect("preview with domain pack");

    let layer3 = &preview.layers[2];
    assert_eq!(layer3.layer, 3);
    assert!(
        layer3.content.contains("L0/L1 渐进披露索引"),
        "expected progressive disclosure header: {}",
        layer3.content
    );
    assert!(
        layer3.content.contains("量化研究与风控守护领域包"),
        "expected L0 title: {}",
        layer3.content
    );
    assert!(
        layer3.content.contains("核查项：4 条"),
        "expected checklist count instead of full checklist dump: {}",
        layer3.content
    );
    assert!(
        !layer3.content.contains("Look-ahead Bias"),
        "full checklist items must NOT be dumped verbatim in L0/L1 Layer 3 index"
    );
    assert!(layer3.char_count > 0 && layer3.estimated_tokens > 0);
    assert!(preview.total_char_count >= layer3.char_count);
    assert!(preview.total_estimated_tokens >= layer3.estimated_tokens);

    // Disabling the DomainPack in asset_packages must remove it from Layer 3 injection.
    let reg = crate::asset_registry::AssetRegistryService::new(pool.clone());
    reg.set_enabled("local/domain_pack/quant-risk-guard@1.0.0", false)
        .await
        .expect("disable domain pack");
    let preview_after_disable =
        preview_member_five_layer_context(&pool, &identity_id, None, Some(ws_id))
            .await
            .expect("preview after disable");
    assert!(
        !preview_after_disable.layers[2]
            .content
            .contains("quant-risk-guard"),
        "disabled DomainPack must not remain in Layer 3: {}",
        preview_after_disable.layers[2].content
    );
}
