use std::fs;

use db::models::project::CreateProject;
use git::GitService;
use services::services::{project::ProjectService, repo::RepoService};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tempfile::TempDir;

async fn pool() -> sqlx::SqlitePool {
    let options = SqliteConnectOptions::new()
        .filename(":memory:")
        .create_if_missing(true)
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    sqlx::migrate!("../db/migrations").run(&pool).await.unwrap();
    pool
}

#[tokio::test]
async fn creates_non_git_project_without_initializing_git() {
    let root = TempDir::new().unwrap();
    let folder = root.path().join("notes");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("readme.txt"), "hi").unwrap();

    let pool = pool().await;
    let project = ProjectService::new()
        .create_project(
            &pool,
            &RepoService::new(),
            CreateProject {
                name: "notes".into(),
                root_path: folder.to_string_lossy().into_owned(),
                parent_project_id: None,
                repositories: vec![],
            },
        )
        .await
        .unwrap();

    assert!(!project.is_git);
    assert!(!folder.join(".git").exists());
    assert!(!project.hidden);
}

#[tokio::test]
async fn ensure_home_project_is_idempotent_non_git_folder() {
    let pool = pool().await;
    let projects = ProjectService::new();
    let repos = RepoService::new();
    let (first, second) = tokio::try_join!(
        projects.ensure_home_project(&pool, &repos),
        projects.ensure_home_project(&pool, &repos),
    )
    .unwrap();

    assert_eq!(first.id, second.id);
    assert!(!first.is_git);
    assert!(first.is_home);
    assert!(!first.root_path.is_empty());
}

#[tokio::test]
async fn preview_import_lists_only_direct_git_children() {
    let root = TempDir::new().unwrap();
    let parent = root.path().join("mono");
    let api = parent.join("api");
    let nested = parent.join("pkg").join("deep");
    fs::create_dir_all(&api).unwrap();
    fs::create_dir_all(&nested).unwrap();
    GitService::new()
        .initialize_repo_with_main_branch(&api)
        .unwrap();
    GitService::new()
        .initialize_repo_with_main_branch(&nested)
        .unwrap();

    let pool = pool().await;
    let preview = ProjectService::new()
        .preview_import(&pool, &RepoService::new(), parent.to_str().unwrap())
        .await
        .unwrap();

    assert!(!preview.is_git);
    assert_eq!(preview.children.len(), 1);
    assert_eq!(preview.children[0].name, "api");
}

#[tokio::test]
async fn hide_releases_direct_children_and_keeps_grandchildren() {
    let root = TempDir::new().unwrap();
    let a = root.path().join("A");
    let b = a.join("B");
    let c = b.join("C");
    fs::create_dir_all(&c).unwrap();
    GitService::new()
        .initialize_repo_with_main_branch(&b)
        .unwrap();
    GitService::new()
        .initialize_repo_with_main_branch(&c)
        .unwrap();

    let pool = pool().await;
    let service = ProjectService::new();
    let repo = RepoService::new();
    let project_a = service
        .create_project(
            &pool,
            &repo,
            CreateProject {
                name: "A".into(),
                root_path: a.to_string_lossy().into_owned(),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let project_b = service
        .create_project(
            &pool,
            &repo,
            CreateProject {
                name: "B".into(),
                root_path: b.to_string_lossy().into_owned(),
                parent_project_id: Some(project_a.id),
                repositories: vec![db::models::project_repo::CreateProjectRepo {
                    display_name: "B".into(),
                    git_repo_path: b.to_string_lossy().into_owned(),
                }],
            },
        )
        .await
        .unwrap();
    let _project_c = service
        .create_project(
            &pool,
            &repo,
            CreateProject {
                name: "C".into(),
                root_path: c.to_string_lossy().into_owned(),
                parent_project_id: Some(project_b.id),
                repositories: vec![db::models::project_repo::CreateProjectRepo {
                    display_name: "C".into(),
                    git_repo_path: c.to_string_lossy().into_owned(),
                }],
            },
        )
        .await
        .unwrap();

    service.hide_project(&pool, project_a.id).await.unwrap();
    let visible = db::models::project::Project::find_all(&pool).await.unwrap();
    assert!(visible.iter().all(|project| project.id != project_a.id));
    let b = visible.iter().find(|project| project.name == "B").unwrap();
    assert!(b.parent_project_id.is_none());
    let c = visible.iter().find(|project| project.name == "C").unwrap();
    assert_eq!(c.parent_project_id, Some(project_b.id));
}

#[tokio::test]
async fn migrate_splits_sibling_repos_under_shared_parent() {
    let root = TempDir::new().unwrap();
    let parent = root.path().join("mono");
    let api = parent.join("api");
    let web = parent.join("web");
    fs::create_dir_all(&api).unwrap();
    fs::create_dir_all(&web).unwrap();
    GitService::new()
        .initialize_repo_with_main_branch(&api)
        .unwrap();
    GitService::new()
        .initialize_repo_with_main_branch(&web)
        .unwrap();

    let pool = pool().await;
    let service = ProjectService::new();
    let repo = RepoService::new();
    service
        .create_project(
            &pool,
            &repo,
            CreateProject {
                name: "legacy-multi".into(),
                repositories: vec![
                    db::models::project_repo::CreateProjectRepo {
                        display_name: "api".into(),
                        git_repo_path: api.to_string_lossy().into_owned(),
                    },
                    db::models::project_repo::CreateProjectRepo {
                        display_name: "web".into(),
                        git_repo_path: web.to_string_lossy().into_owned(),
                    },
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    service
        .migrate_multi_repo_projects(&pool, &repo)
        .await
        .unwrap();
    service
        .migrate_multi_repo_projects(&pool, &repo)
        .await
        .unwrap();

    let visible = db::models::project::Project::find_all(&pool).await.unwrap();
    let folder = visible
        .iter()
        .find(|project| !project.is_git)
        .expect("shared parent folder");
    let children: Vec<_> = visible
        .iter()
        .filter(|project| project.parent_project_id == Some(folder.id))
        .collect();
    assert_eq!(children.len(), 2);
    assert!(children.iter().all(|project| project.is_git));
    assert!(
        !db::models::project::Project::has_multi_repo_project(&pool)
            .await
            .unwrap()
    );
}

#[tokio::test]
async fn migrate_keeps_containing_repo_as_parent() {
    let root = TempDir::new().unwrap();
    let outer = root.path().join("outer");
    let inner = outer.join("inner");
    fs::create_dir_all(&inner).unwrap();
    GitService::new()
        .initialize_repo_with_main_branch(&outer)
        .unwrap();
    GitService::new()
        .initialize_repo_with_main_branch(&inner)
        .unwrap();

    let pool = pool().await;
    let service = ProjectService::new();
    let repo = RepoService::new();
    let original = service
        .create_project(
            &pool,
            &repo,
            CreateProject {
                name: "outer".into(),
                repositories: vec![
                    db::models::project_repo::CreateProjectRepo {
                        display_name: "outer".into(),
                        git_repo_path: outer.to_string_lossy().into_owned(),
                    },
                    db::models::project_repo::CreateProjectRepo {
                        display_name: "inner".into(),
                        git_repo_path: inner.to_string_lossy().into_owned(),
                    },
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap();

    service
        .migrate_multi_repo_projects(&pool, &repo)
        .await
        .unwrap();

    let visible = db::models::project::Project::find_all(&pool).await.unwrap();
    let parent = visible
        .iter()
        .find(|project| project.id == original.id)
        .unwrap();
    assert!(parent.is_git);
    assert!(parent.parent_project_id.is_none());
    let inner_project = visible
        .iter()
        .find(|project| project.name == "inner")
        .unwrap();
    assert_eq!(inner_project.parent_project_id, Some(parent.id));
    assert_eq!(
        db::models::project_repo::ProjectRepo::find_repos_for_project(&pool, parent.id)
            .await
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn archive_restore_duplicate_and_delete_project_lifecycle() {
    let root = TempDir::new().unwrap();
    let folder = root.path().join("quant-flow");
    fs::create_dir_all(&folder).unwrap();
    GitService::new()
        .initialize_repo_with_main_branch(&folder)
        .unwrap();
    let sentinel_file = folder.join("sentinel.txt");
    fs::write(&sentinel_file, "must never be deleted").unwrap();

    let pool = pool().await;
    let service = ProjectService::new();
    let repos = RepoService::new();

    let src = service
        .create_project(
            &pool,
            &repos,
            CreateProject {
                name: "量化分析".into(),
                root_path: folder.to_string_lossy().into_owned(),
                parent_project_id: None,
                repositories: vec![db::models::project_repo::CreateProjectRepo {
                    display_name: "quant-flow".into(),
                    git_repo_path: folder.to_string_lossy().into_owned(),
                }],
            },
        )
        .await
        .unwrap();
    let src_id_str = src.id.to_string();

    // Seed ProjectContext (including isolated_memory_root), DeskStage, project Bot + Layer 5 memory,
    // and historical Work + WorkItem + Talk link.
    sqlx::query(
        "INSERT INTO project_contexts (
            project_id, flow_blueprint_ref, mounted_domain_packs_json,
            constitution_paths_json, private_rules_md, isolated_memory_root
         ) VALUES (?, 'local/flow_blueprint/quant-analysis@1.0.0', '[\"pack-a\"]', '[\"AGENTS.md\"]', '# Rules', '/private/mem/src')",
    )
    .bind(&src_id_str)
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO desk_stages (
            id, project_id, stage_key, name, status, group_space_id,
            edges_json, position_json, exit_contract_json, sort_order
         ) VALUES ('st-src-1', ?, 'data_collection', '数据收集组', 'active', 'space-src-1',
                   '[{\"target_stage_key\":\"analysis\",\"edge_kind\":\"flow\"}]', '{\"x\":10,\"y\":20}', '{\"gate\":true}', 1)",
    )
    .bind(&src_id_str)
    .execute(&pool)
    .await
    .unwrap();

    // Seed collaboration spaces for Desk group and Master Talk to verify P1-4 cascade deletion.
    sqlx::query(
        "INSERT INTO collaboration_spaces (id, workspace_id, name, created_at)
         VALUES ('space-src-1', 'ws-src-1', '数据收集组', '2026-12-07T00:00:00Z'),
                ('space-talk-src-1', 'ws-src-1', 'Talk 1', '2026-12-07T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO master_talks (id, workspace_id, project_id, title, space_id, created_at, updated_at)
         VALUES ('talk-src-1', 'ws-src-1', ?, 'Talk 1', 'space-talk-src-1', '2026-12-07T00:00:00Z', '2026-12-07T00:00:00Z')",
    )
    .bind(&src_id_str)
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO collaboration_members (
            id, name, role_id, agent, model, created_at, project_id, department,
            write_access, mounted_skills_json, mounted_mcps_json, memory_enabled
         ) VALUES ('bot-src-1', '研究员小北', 'researcher', 'codex', 'gpt-5', '2026-12-05T00:00:00Z',
                   ?, 'research', 'read_only', '[\"skill-1\"]', '[\"mcp-1\"]', 1)",
    )
    .bind(&src_id_str)
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO works (id, project_id, title) VALUES ('work-src-1', ?, '公司 A 量化分析')",
    )
    .bind(&src_id_str)
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO work_items (id, project_id, desk_stage_id, work_id, title)
         VALUES ('wi-src-1', ?, 'st-src-1', 'work-src-1', '数据收集 · 公司 A')",
    )
    .bind(&src_id_str)
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO talk_work_links (id, project_id, talk_id, work_id)
         VALUES ('twl-src-1', ?, 'talk-1', 'work-src-1')",
    )
    .bind(&src_id_str)
    .execute(&pool)
    .await
    .unwrap();

    // 1. Duplicate project -> copies repo bindings, context (without memory root), stages (reset), and bots,
    //    and NEVER copies works, work_items, or talk_work_links.
    let dup = service
        .duplicate_project(&pool, src.id, "  量化分析-副本  ")
        .await
        .expect("duplicate project");
    assert_ne!(dup.id, src.id);
    assert_eq!(dup.name, "量化分析-副本");
    assert_eq!(dup.root_path, src.root_path);
    assert!(dup.archived_at.is_none());
    let dup_id_str = dup.id.to_string();

    let dup_repos = db::models::project_repo::ProjectRepo::find_repos_for_project(&pool, dup.id)
        .await
        .unwrap();
    assert_eq!(dup_repos.len(), 1);

    let (bp, packs, rules, mem_root): (Option<String>, String, String, Option<String>) =
        sqlx::query_as(
            "SELECT flow_blueprint_ref, mounted_domain_packs_json, private_rules_md, isolated_memory_root
             FROM project_contexts WHERE project_id = ?",
        )
        .bind(&dup_id_str)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(bp.as_deref(), Some("local/flow_blueprint/quant-analysis@1.0.0"));
    assert_eq!(packs, "[\"pack-a\"]");
    assert_eq!(rules, "# Rules");
    assert_eq!(mem_root, None, "duplicate must never reuse source isolated_memory_root");

    let dup_stage: (String, String, String, Option<String>) = sqlx::query_as(
        "SELECT id, stage_key, status, group_space_id FROM desk_stages WHERE project_id = ?",
    )
    .bind(&dup_id_str)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_ne!(dup_stage.0, "st-src-1");
    assert_eq!(dup_stage.1, "data_collection");
    assert_eq!(dup_stage.2, "pending");
    assert_eq!(dup_stage.3, None);

    let dup_bot: (String, String, String, String) = sqlx::query_as(
        "SELECT id, name, write_access, mounted_skills_json FROM collaboration_members WHERE project_id = ?",
    )
    .bind(&dup_id_str)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_ne!(dup_bot.0, "bot-src-1");
    assert_eq!(dup_bot.1, "研究员小北");
    assert_eq!(dup_bot.2, "read_only");
    assert_eq!(dup_bot.3, "[\"skill-1\"]");

    let dup_works: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM works WHERE project_id = ?")
        .bind(&dup_id_str)
        .fetch_one(&pool)
        .await
        .unwrap();
    let dup_items: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM work_items WHERE project_id = ?")
            .bind(&dup_id_str)
            .fetch_one(&pool)
            .await
            .unwrap();
    let dup_links: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM talk_work_links WHERE project_id = ?")
            .bind(&dup_id_str)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((dup_works, dup_items, dup_links), (0, 0, 0));

    // Blank duplicate name rejected.
    assert!(service.duplicate_project(&pool, src.id, "   ").await.is_err());

    // 2. Archive moves project out of active list and into archived library; Restore brings it back.
    let archived = service.archive_project(&pool, src.id).await.unwrap();
    assert!(archived.archived_at.is_some());
    assert!(!archived.hidden);

    let active_after_archive = db::models::project::Project::find_all(&pool).await.unwrap();
    assert!(active_after_archive.iter().all(|p| p.id != src.id));
    assert!(active_after_archive.iter().any(|p| p.id == dup.id));

    let archived_list = service.list_archived_projects(&pool).await.unwrap();
    assert_eq!(archived_list.len(), 1);
    assert_eq!(archived_list[0].id, src.id);

    // Archive `dup` temporarily too so `folder` has only archived projects; re-importing must restore
    // one cleanly rather than returning an invisible archived project.
    service.archive_project(&pool, dup.id).await.unwrap();
    let reimported = service
        .create_project(
            &pool,
            &repos,
            CreateProject {
                name: "量化分析".into(),
                root_path: folder.to_string_lossy().into_owned(),
                parent_project_id: None,
                repositories: vec![],
            },
        )
        .await
        .unwrap();
    assert!(
        reimported.id == src.id || reimported.id == dup.id,
        "re-import should reuse one of the existing projects for the folder"
    );
    assert!(
        reimported.archived_at.is_none(),
        "re-importing an archived folder must clear archived_at so it becomes visible"
    );

    // Put both into known states: restore `dup`, archive `src`, then explicitly restore `src`.
    service.restore_project(&pool, dup.id).await.unwrap();
    service.archive_project(&pool, src.id).await.unwrap();
    let restored = service.restore_project(&pool, src.id).await.unwrap();
    assert!(restored.archived_at.is_none());
    let active_after_restore = db::models::project::Project::find_all(&pool).await.unwrap();
    assert!(active_after_restore.iter().any(|p| p.id == src.id));
    assert!(service.list_archived_projects(&pool).await.unwrap().is_empty());

    // Global home project cannot be archived or deleted.
    let home = service.ensure_home_project(&pool, &repos).await.unwrap();
    assert!(service.archive_project(&pool, home.id).await.is_err());
    assert!(service.delete_project(&pool, home.id).await.is_err());

    // Seed member_facts & work_item_assignments to ensure delete_project cleans up cleanly under FK enforcement.
    sqlx::query(
        "INSERT INTO member_facts (member_id, content, scope, updated_at, origin)
         VALUES ('bot-src-1', 'prefers PIT', 'global', '2026-12-07T00:00:00Z', 'user')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO work_item_assignments (id, work_item_id, member_id) VALUES ('assign-src-1', 'wi-src-1', 'bot-src-1')",
    )
    .execute(&pool)
    .await
    .unwrap();

    // 3. Delete cleans up all DB firm-domain rows while leaving local disk repository untouched.
    let deleted_rows = service.delete_project(&pool, src.id).await.unwrap();
    assert_eq!(deleted_rows, 1);
    assert!(sentinel_file.exists(), "local repository files must never be deleted");

    for table in [
        "talk_work_links",
        "work_items",
        "works",
        "desk_stages",
        "master_talks",
        "project_contexts",
        "collaboration_members",
    ] {
        let remaining: i64 = sqlx::query_scalar(&format!(
            "SELECT COUNT(*) FROM {table} WHERE project_id = ?"
        ))
        .bind(&src_id_str)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(remaining, 0, "expected 0 orphan rows in {table}");
    }
    let remaining_spaces: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM collaboration_spaces WHERE id IN ('space-src-1', 'space-talk-src-1')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(remaining_spaces, 0, "delete_project must purge desk and master talk spaces");
    let remaining_facts: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM member_facts WHERE member_id = 'bot-src-1'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(remaining_facts, 0);
}
