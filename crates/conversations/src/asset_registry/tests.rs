use std::path::Path;

use api_types::AssetKind;
use serde_json::json;

use super::*;
use crate::collaboration::{
    Department, UpdateMemberProfile, UpsertProjectContext, WriteAccess,
    update_member_profile_with_write_access, upsert_project_context,
};

#[test]
fn asset_package_id_parses_valid_and_rejects_invalid_formats() {
    let valid = AssetPackageId::parse("local/flow_blueprint/quant-multi-model-dev@1.0.0")
        .expect("valid asset id");
    assert_eq!(valid.namespace, "local");
    assert_eq!(valid.kind, AssetKind::FlowBlueprint);
    assert_eq!(valid.slug, "quant-multi-model-dev");
    assert_eq!(valid.version, "1.0.0");

    let prerelease =
        AssetPackageId::parse("firm.alpha/domain_pack/risk-guard@2.1.0-rc.1+build.4")
            .expect("valid semver prerelease");
    assert_eq!(prerelease.kind, AssetKind::DomainPack);
    assert_eq!(prerelease.version, "2.1.0-rc.1+build.4");

    for invalid in [
        "",
        "local/flow_blueprint/no-version",
        "local/unknown_kind/foo@1.0.0",
        "Local/role/uppercase-ns@1.0.0",
        "local/role/Bad_Slug@1.0.0",
        "local/role/slug@1.0",
        "local/role/slug@01.0.0",
        "../role/escape@1.0.0",
        "local/role/a/b@1.0.0",
        "local/role/slug@1.0.0@extra",
    ] {
        assert!(
            AssetPackageId::parse(invalid).is_err(),
            "expected '{invalid}' to be rejected"
        );
    }
}

#[test]
fn export_sanitizer_blocks_paths_secrets_repos_and_private_fields() {
    // 1. Machine absolute paths (/mnt/d/, /home/, C:\)
    for bad_path in [
        "/mnt/d/WSL/projects/quant-analysis/AGENTS.md",
        "/home/alice/.config/devflow/secret.env",
        "C:\\Users\\bob\\work\\repo",
        "D:/secret/config.yaml",
        "file:///mnt/d/WSL/projects/dimo",
    ] {
        let manifest = json!({
            "id": "local/role/reviewer@1.0.0",
            "kind": "role",
            "title": "Reviewer",
            "summary": format!("Read rules from {bad_path}"),
            "engine_tier": "reasoning_review"
        });
        let report = ExportSanitizer::sanitize_value(&manifest, &[], &[]);
        assert!(
            !report.passed && report.blocked,
            "expected path '{bad_path}' to be blocked"
        );
        assert!(
            report.violations.iter().any(|v| v.rule == "absolute_path"),
            "expected absolute_path rule for '{bad_path}', got {:?}",
            report.violations
        );
        assert!(report.sanitized_manifest_json.is_none());
    }

    // 2. API keys / tokens / credentials
    for secret in [
        "Use key sk-proj1234567890abcdef",
        "Token ghp_1234567890abcdefghijklmnop",
        "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
        "password = SuperSecretPassword99",
    ] {
        let manifest = json!({
            "id": "local/skill/test-skill@1.0.0",
            "kind": "skill",
            "title": "Test Skill",
            "summary": secret,
        });
        let report = ExportSanitizer::sanitize_value(&manifest, &[], &[]);
        assert!(report.blocked, "expected secret '{secret}' to be blocked");
        assert!(
            report.violations.iter().any(|v| v.rule == "credential_secret"),
            "expected credential_secret rule for '{secret}', got {:?}",
            report.violations
        );
        // Ensure raw secret is never echoed back verbatim in matched_excerpt.
        for v in &report.violations {
            assert!(!v.matched_excerpt.contains("sk-proj1234567890abcdef"));
            assert!(!v.matched_excerpt.contains("ghp_1234567890abcdefghijklmnop"));
        }
    }

    // 3. Hardcoded repo URL and explicit project-private forbidden term
    let repo_manifest = json!({
        "id": "local/domain_pack/alpha-pack@1.0.0",
        "kind": "domain_pack",
        "title": "Alpha Pack",
        "summary": "Sync from https://github.com/acme/private-quant-core and quant-analysis",
    });
    let report = ExportSanitizer::sanitize_value(
        &repo_manifest,
        &[],
        &["quant-analysis".to_string()],
    );
    assert!(report.blocked);
    assert!(
        report
            .violations
            .iter()
            .filter(|v| v.rule == "private_repo_ref")
            .count()
            >= 2
    );

    // 4. Disallowed Layer 4/5 private fields
    let private_field_manifest = json!({
        "id": "local/flow_blueprint/clean@1.0.0",
        "kind": "flow_blueprint",
        "title": "Clean Flow",
        "summary": "Generic flow",
        "private_rules_md": "Never leak this",
        "constitution_paths": ["AGENTS.md"]
    });
    let report = ExportSanitizer::sanitize_value(&private_field_manifest, &[], &[]);
    assert!(report.blocked);
    assert!(
        report
            .violations
            .iter()
            .any(|v| v.rule == "disallowed_field" && v.field_path == "$.private_rules_md")
    );
}

#[test]
fn export_sanitizer_accepts_clean_flow_blueprint_and_round_trips() {
    let raw = include_str!(
        "../../../../assets/firm-packages/flow-blueprints/quant-multi-model-dev/asset.json"
    );
    let report = ExportSanitizer::sanitize_json_str(raw, &[], &[]);
    assert!(report.passed, "expected clean blueprint to pass: {:?}", report.violations);
    assert!(!report.blocked);
    assert_eq!(report.checked_layers, vec![1, 2, 3]);
    assert_eq!(
        report.asset_id.as_deref(),
        Some("local/flow_blueprint/quant-multi-model-dev@1.0.0")
    );
    assert_eq!(report.kind, Some(AssetKind::FlowBlueprint));

    let reimported = report
        .sanitized_manifest_json
        .expect("sanitized manifest output");
    let parsed_val: Value = serde_json::from_str(&reimported).expect("re-parse clean json");
    let meta = parse_manifest_metadata(&parsed_val).expect("re-validate metadata");
    assert_eq!(meta.id.slug, "quant-multi-model-dev");
    assert_eq!(meta.engine_tier.as_deref(), Some("orchestrator_standard"));
}

#[tokio::test]
async fn asset_registry_syncs_builtins_and_local_directory_and_rejects_dirty_files() {
    let db = db::DBService::new_in_memory_for_tests()
        .await
        .expect("in-memory db");
    let service = AssetRegistryService::new(db.pool.clone());

    let temp = tempfile::tempdir().expect("temp dir");
    let valid_dir = temp.path().join("roles").join("custom-auditor");
    std::fs::create_dir_all(&valid_dir).expect("mkdir valid");
    std::fs::write(
        valid_dir.join("asset.json"),
        serde_json::to_string_pretty(&json!({
            "schema_version": "1.0",
            "id": "local/role/custom-auditor@1.0.0",
            "kind": "role",
            "title": "自定义审计员",
            "summary": "只读合规审计岗位原型",
            "department": "review_qa",
            "write_access": "read_only",
            "engine_tier": "reasoning_review",
            "persona_file": "persona.md"
        }))
        .unwrap(),
    )
    .expect("write valid manifest");
    std::fs::write(
        valid_dir.join("persona.md"),
        "你是独立审计员，仅基于证据出具结论。",
    )
    .expect("write valid persona");

    let dirty_dir = temp.path().join("roles").join("dirty-role");
    std::fs::create_dir_all(&dirty_dir).expect("mkdir dirty");
    std::fs::write(
        dirty_dir.join("asset.json"),
        serde_json::to_string_pretty(&json!({
            "schema_version": "1.0",
            "id": "local/role/dirty-role@1.0.0",
            "kind": "role",
            "title": "Dirty Role",
            "summary": "Reads /mnt/d/WSL/projects/secret-repo directly"
        }))
        .unwrap(),
    )
    .expect("write dirty manifest");

    let summary = service
        .sync_local_roots(&[temp.path().to_path_buf()], true)
        .await
        .expect("sync roots");
    assert!(summary.synced_count >= 7, "6 builtins + 1 valid local package");
    assert_eq!(summary.skipped_count, 1, "dirty package must be rejected");
    assert_eq!(summary.warnings.len(), 1);
    assert!(summary.warnings[0].contains("absolute_path"));

    let all = service.list_packages(None, false).await.expect("list all");
    assert!(all.iter().any(|p| p.id == "local/role/custom-auditor@1.0.0"));
    assert!(!all.iter().any(|p| p.id == "local/role/dirty-role@1.0.0"));

    // Verify all 5 AssetKind categories are present from builtins.
    for kind in [
        AssetKind::FlowBlueprint,
        AssetKind::DomainPack,
        AssetKind::Role,
        AssetKind::Skill,
        AssetKind::McpPack,
    ] {
        let items = service
            .list_packages(Some(kind), true)
            .await
            .expect("list by kind");
        assert!(
            !items.is_empty(),
            "expected at least one builtin sample for kind '{}'",
            kind.as_str()
        );
    }

    // Verify set_enabled toggles persistence cleanly.
    let disabled = service
        .set_enabled("local/role/custom-auditor@1.0.0", false)
        .await
        .expect("disable package");
    assert!(!disabled.enabled);
    let enabled_only = service
        .list_packages(Some(AssetKind::Role), true)
        .await
        .expect("enabled roles");
    assert!(!enabled_only.iter().any(|p| p.id == "local/role/custom-auditor@1.0.0"));
}

#[tokio::test]
async fn dry_run_export_member_reads_only_layers_1_to_3_and_ignores_project_private_layer_4() {
    let db = db::DBService::new_in_memory_for_tests()
        .await
        .expect("in-memory db");
    let pool = db.pool.clone();
    let service = AssetRegistryService::new(pool.clone());

    sqlx::query(
        "INSERT INTO collaboration_members (id, name, created_at)
         VALUES ('bot-quant-arch', 'Quant Architect', '2026-12-04T00:00:00Z')",
    )
    .execute(&pool)
    .await
    .expect("insert bot");

    // Put sensitive local paths and project-private rules in Layer 4 ProjectContext.
    upsert_project_context(
        &pool,
        UpsertProjectContext {
            project_id: "proj-secret-alpha".to_string(),
            constitution_paths: Some(vec!["/mnt/d/WSL/projects/secret-alpha/AGENTS.md".to_string()]),
            private_rules_md: Some("绝密项目规则：sk-secret1234567890abcd".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("upsert project context");

    update_member_profile_with_write_access(
        &pool,
        "bot-quant-arch",
        UpdateMemberProfile {
            project_id: Some(Some("proj-secret-alpha".to_string())),
            department: Some(Department::Architecture),
            mounted_domain_packs: Some(vec!["local/domain_pack/quant-risk-guard@1.0.0".to_string()]),
            mounted_skills: Some(vec!["arch-council".to_string()]),
            mounted_mcps: Some(vec!["readonly-docs".to_string()]),
            ..Default::default()
        },
        Some(WriteAccess::ReadOnly),
    )
    .await
    .expect("update member profile");

    // Export from live Bot must read ONLY Layers 1-3, so Layer 4 private path/secret never leaks!
    let report = service
        .dry_run_export(DryRunExportRequest {
            member_id: Some("bot-quant-arch".to_string()),
            ..Default::default()
        })
        .await
        .expect("dry run export member");
    assert!(
        report.passed && !report.blocked,
        "clean Layer 1-3 bot export must pass even when Layer 4 has private paths/keys: {:?}",
        report.violations
    );
    assert_eq!(report.checked_layers, vec![1, 2, 3]);
    let manifest_text = report.sanitized_manifest_json.expect("clean manifest");
    assert!(!manifest_text.contains("proj-secret-alpha"));
    assert!(!manifest_text.contains("/mnt/d/"));
    assert!(!manifest_text.contains("sk-secret"));
    assert!(manifest_text.contains("quant-risk-guard"));
    assert!(manifest_text.contains("read_only"));

    // Verify repo directory manifests on disk also pass sanitizer.
    let disk_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("assets")
        .join("firm-packages");
    assert!(disk_root.is_dir(), "expected assets/firm-packages on disk");
    for manifest_file in discover_manifest_files(&disk_root) {
        let raw = std::fs::read_to_string(&manifest_file).expect("read disk asset.json");
        let check = ExportSanitizer::sanitize_json_str(&raw, &[], &[]);
        assert!(
            check.passed,
            "disk sample {} failed sanitizer: {:?}",
            manifest_file.display(),
            check.violations
        );
    }
}

#[test]
fn export_sanitizer_never_echoes_raw_secrets_and_blocks_env_and_id_segment_leaks() {
    let raw_key = "sk-proj1234567890abcdef";
    let raw_gh = "ghp_1234567890abcdefghijklmnop";
    let raw_pwd = "hunter2hunter2";

    // P1-1: Path + adjacent secret, invalid department, invalid id, and malformed JSON must NEVER echo raw secrets.
    let path_plus_secret = json!({
        "id": "local/role/reviewer@1.0.0",
        "kind": "role",
        "title": "Reviewer",
        "summary": format!("see /mnt/d/x {raw_key}"),
    });
    let r1 = ExportSanitizer::sanitize_value(&path_plus_secret, &[], &[]);
    assert!(r1.blocked);
    for v in &r1.violations {
        assert!(!v.matched_excerpt.contains(raw_key), "echoed key in {:?}", v);
    }

    let bad_dept = json!({
        "id": raw_key,
        "kind": "role",
        "title": "Reviewer",
        "summary": "Clean summary",
        "department": raw_key,
    });
    let r2 = ExportSanitizer::sanitize_value(&bad_dept, &[], &[]);
    assert!(r2.blocked);
    assert_eq!(r2.asset_id, None, "invalid id must not be echoed into asset_id");
    for v in &r2.violations {
        assert!(!v.matched_excerpt.contains(raw_key), "echoed key in {:?}", v);
    }

    let malformed = format!("{{\"summary\":\"{raw_key}\"");
    let r3 = ExportSanitizer::sanitize_json_str(&malformed, &[], &[]);
    assert!(r3.blocked);
    for v in &r3.violations {
        assert!(!v.matched_excerpt.contains(raw_key), "echoed key in {:?}", v);
    }

    // P1-2: Env-style assignments (`OPENAI_API_KEY=sk-...`, `DB_PASSWORD=...`, `GITHUB_TOKEN=ghp_...`)
    // and embedded secret inside valid four-segment ID slug must all be blocked.
    for payload in [
        json!({
            "id": "local/skill/env-leak@1.0.0",
            "kind": "skill",
            "title": "Env Leak",
            "summary": format!("OPENAI_API_KEY={raw_key}")
        }),
        json!({
            "id": "local/skill/db-leak@1.0.0",
            "kind": "skill",
            "title": "DB Leak",
            "summary": format!("DB_PASSWORD={raw_pwd}")
        }),
        json!({
            "id": "local/skill/gh-leak@1.0.0",
            "kind": "skill",
            "title": "GH Leak",
            "summary": format!("GITHUB_TOKEN={raw_gh}")
        }),
        json!({
            "id": format!("local/skill/{raw_key}@1.0.0"),
            "kind": "skill",
            "title": "ID Slug Leak",
            "summary": "Looks harmless"
        }),
    ] {
        let rep = ExportSanitizer::sanitize_value(&payload, &[], &[]);
        assert!(
            rep.blocked,
            "expected credential leak to be blocked for {payload}"
        );
        assert!(
            rep.violations.iter().any(|v| v.rule == "credential_secret"),
            "expected credential_secret violation for {payload}, got {:?}",
            rep.violations
        );
        assert!(rep.asset_id.as_deref().is_none_or(|id| !id.contains(raw_key)));
        for v in &rep.violations {
            assert!(!v.matched_excerpt.contains(raw_key));
            assert!(!v.matched_excerpt.contains(raw_gh));
            assert!(!v.matched_excerpt.contains(raw_pwd));
        }
    }

    // R2 P1-1: Object keys themselves are scanned (secret-named keys, raw key in key name, path in key name).
    for key_payload in [
        json!({
            "id": "local/skill/key-secret@1.0.0",
            "kind": "skill",
            "title": "Key Secret",
            "summary": "Clean summary",
            "db_password": raw_pwd
        }),
        json!({
            "id": "local/skill/key-token@1.0.0",
            "kind": "skill",
            "title": "Key Token",
            "summary": "Clean summary",
            raw_key: "x"
        }),
        json!({
            "id": "local/skill/key-path@1.0.0",
            "kind": "skill",
            "title": "Key Path",
            "summary": "Clean summary",
            "/mnt/d/WSL/secret": "x"
        }),
    ] {
        let rep = ExportSanitizer::sanitize_value(&key_payload, &[], &[]);
        assert!(
            rep.blocked,
            "expected key-level leak to be blocked for {key_payload}"
        );
        for v in &rep.violations {
            assert!(!v.field_path.contains(raw_key), "field_path echoed raw key: {:?}", v);
            assert!(!v.field_path.contains("/mnt/d/"), "field_path echoed path: {:?}", v);
            assert!(!v.matched_excerpt.contains(raw_key));
            assert!(!v.matched_excerpt.contains(raw_pwd));
        }
    }

    // R3/R4/R5 P1: camelCase, snake_case, and compact lowercase secret keys.
    for secret_key in [
        "clientSecret",
        "dbPassword",
        "accessToken",
        "privateKey",
        "secretKey",
        "secret_key",
        "signingKey",
        "encryptionKey",
        "encryption_key",
        "secretkey",
        "accesstoken",
        "dbpassword",
        "dbpwd",
        "signingkey",
        "encryptionkey",
        "credentials",
    ] {
        let key_payload = json!({
            "id": "local/skill/camel-secret@1.0.0",
            "kind": "skill",
            "title": "Secret Key Test",
            "summary": "Clean summary",
            secret_key: raw_pwd
        });
        let rep = ExportSanitizer::sanitize_value(&key_payload, &[], &[]);
        assert!(
            rep.blocked,
            "expected secret key '{secret_key}' to be blocked"
        );
        assert!(rep.sanitized_manifest_json.is_none());
        for v in &rep.violations {
            assert!(!v.matched_excerpt.contains(raw_pwd));
            assert!(!v.field_path.contains(raw_pwd));
        }
    }

    // R4/R5 P1: camelCase and compact lowercase secret assignments inside text values + path-adjacent echo.
    for text_leak in [
        format!("dbPassword={raw_pwd}"),
        "accessToken: abcd1234efgh".to_string(),
        format!("secretKey={raw_pwd}"),
        format!("dbpassword={raw_pwd}"),
        format!("dbpwd={raw_pwd}"),
        "accesstoken: abcd1234efgh".to_string(),
        format!("encryptionkey={raw_pwd}"),
        format!("/home/alice/x&dbpassword={raw_pwd}"),
    ] {
        let rep = ExportSanitizer::sanitize_value(
            &json!({
                "id": "local/skill/val-leak@1.0.0",
                "kind": "skill",
                "title": "Value Leak",
                "summary": text_leak
            }),
            &[],
            &[],
        );
        assert!(rep.blocked, "expected text leak '{text_leak}' to be blocked");
        for v in &rep.violations {
            assert!(!v.matched_excerpt.contains(raw_pwd), "leaked raw_pwd in {:?}", v);
            assert!(!v.matched_excerpt.contains("abcd1234efgh"), "leaked token in {:?}", v);
        }
    }

    // R2/R3/R4 P1-1 & P1-2: Secret attached via ANY separator OR letter-glued (`Keysk-...`, `tokenghp_...`)
    // must be detected and redacted BEFORE truncation (and in object keys without echoing in `field_path`).
    for glued in [
        format!("/home/alice/projects/quant/AGENTS.md&{raw_key}"),
        format!("/home/alice/projects/quant/AGENTS.md+{raw_key}"),
        format!("/home/alice/projects/quant/AGENTS.md.{raw_key}"),
        format!("/home/alice/projects/quant/AGENTS.md#{raw_key}"),
        format!("/home/alice/projects/quant/AGENTS.md-{raw_key}"),
        format!("Key{raw_key}"),
        "Keysk-proj-1234567890abcdef".to_string(),
        format!("token{raw_gh}"),
    ] {
        let rep = ExportSanitizer::sanitize_value(
            &json!({
                "id": "local/role/reviewer@1.0.0",
                "kind": "role",
                "title": "Reviewer",
                "summary": glued,
            }),
            &[],
            &[],
        );
        assert!(rep.blocked, "expected glued secret '{glued}' to be blocked");
        for v in &rep.violations {
            assert!(!v.matched_excerpt.contains("sk-proj"), "leaked in {:?}", v);
            assert!(!v.matched_excerpt.contains("ghp_1234"), "leaked in {:?}", v);
        }
    }

    for glued_key in [format!("Key{raw_key}"), format!("token{raw_gh}")] {
        let glued_key_payload = json!({
            "id": "local/role/reviewer@1.0.0",
            "kind": "role",
            "title": "Reviewer",
            "summary": "Clean summary",
            glued_key: { "x": format!("password={raw_pwd}") }
        });
        let r_glued_key = ExportSanitizer::sanitize_value(&glued_key_payload, &[], &[]);
        assert!(r_glued_key.blocked);
        for v in &r_glued_key.violations {
            assert!(!v.field_path.contains("sk-proj"), "glued key leaked in field_path: {:?}", v);
            assert!(!v.field_path.contains("ghp_1234"), "glued key leaked in field_path: {:?}", v);
            assert!(!v.matched_excerpt.contains("sk-proj"), "glued key leaked in excerpt: {:?}", v);
            assert!(!v.matched_excerpt.contains("ghp_1234"), "glued key leaked in excerpt: {:?}", v);
        }
    }

    // Ordinary prose hyphenated words and versioned slugs like `task-scheduler-v2` or
    // `quant-risk-model-2026` must NOT false-positive.
    let benign = json!({
        "id": "local/skill/quant-risk-model-2026@1.0.0",
        "kind": "skill",
        "title": "Task Scheduler V2",
        "summary": "Handles task-description-handler, task-scheduler-v2, and quant-risk-model-2026 cleanly"
    });
    let r_benign = ExportSanitizer::sanitize_value(&benign, &[], &[]);
    assert!(r_benign.passed, "benign words/slugs must not false-positive: {:?}", r_benign.violations);
}

#[test]
fn semver_sort_key_orders_numeric_versions_above_lexicographic() {
    assert!(semver_sort_key("1.10.0") > semver_sort_key("1.9.0"));
    assert!(semver_sort_key("10.0.0") > semver_sort_key("2.0.0"));
    assert!(semver_sort_key("1.0.0") > semver_sort_key("1.0.0-rc.1"));
}

#[tokio::test]
async fn export_zip_and_import_zip_round_trip_and_block_dirty_or_traversal_archives() {
    use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
    use std::io::Write;
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    let db_src = db::DBService::new_in_memory_for_tests()
        .await
        .expect("src db");
    let src_service = AssetRegistryService::new(db_src.pool.clone());
    // Seed builtins.
    let seeded = src_service.list_packages(None, false).await.expect("seed");
    assert!(seeded.len() >= 6);

    // 1. Export selected subset (FlowBlueprint + DomainPack + Role) with custom rename.
    let selected_ids = vec![
        "local/flow_blueprint/quant-multi-model-dev@1.0.0".to_string(),
        "local/domain_pack/quant-risk-guard@1.0.0".to_string(),
        "local/role/quant-architect@1.0.0".to_string(),
    ];
    let exported = src_service
        .export_zip(
            &selected_ids,
            Some("local/flow_blueprint/quant-multi-model-dev@1.0.0"),
            Some("my-quant-firm-template"),
            &[],
        )
        .await
        .expect("export zip");
    assert!(exported.passed && !exported.blocked, "{:?}", exported.violations);
    assert_eq!(exported.file_name, "my-quant-firm-template.zip");
    assert_eq!(exported.checked_layers, vec![1, 2, 3]);
    assert_eq!(exported.included_assets.len(), 3);
    assert!(exported.byte_size > 100);
    let zip_b64 = exported.zip_base64.expect("zip base64");

    // 2. Import that exact ZIP into a brand-new database + temp persist root.
    let db_dst = db::DBService::new_in_memory_for_tests()
        .await
        .expect("dst db");
    let dst_service = AssetRegistryService::new(db_dst.pool.clone());
    let temp = tempfile::tempdir().expect("temp persist dir");
    let imported = dst_service
        .import_zip(&zip_b64, Some(temp.path()))
        .await
        .expect("import zip");
    assert!(imported.passed, "{:?}", imported.violations);
    assert_eq!(imported.imported_count, 3);
    assert!(temp
        .path()
        .join("roles")
        .join("quant-architect")
        .join("persona.md")
        .is_file());
    assert!(imported
        .packages
        .iter()
        .any(|p| p.id == "local/flow_blueprint/quant-multi-model-dev@1.0.0"));

    // 3. Export blocked when forbidden_terms matches manifest content.
    let blocked_export = src_service
        .export_zip(
            &selected_ids,
            Some("local/flow_blueprint/quant-multi-model-dev@1.0.0"),
            Some("blocked.zip"),
            &["quant-risk-guard".to_string()],
        )
        .await
        .expect("blocked export");
    assert!(!blocked_export.passed && blocked_export.blocked);
    assert!(blocked_export.zip_base64.is_none());
    assert_eq!(blocked_export.byte_size, 0);
    assert!(!blocked_export.violations.is_empty());

    // 4. Dirty ZIP containing machine path & API key is rejected atomically with 0 imported.
    let mut dirty_buf = std::io::Cursor::new(Vec::<u8>::new());
    {
        let mut w = ZipWriter::new(&mut dirty_buf);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        w.start_file("roles/leaky/asset.json", opts).unwrap();
        w.write_all(
            serde_json::to_string(&json!({
                "id": "local/role/leaky@1.0.0",
                "kind": "role",
                "title": "Leaky",
                "summary": "Reads /mnt/d/WSL/secret with sk-proj1234567890abcdef"
            }))
            .unwrap()
            .as_bytes(),
        )
        .unwrap();
        w.finish().unwrap();
    }
    let dirty_b64 = BASE64.encode(dirty_buf.into_inner());
    let dirty_res = dst_service
        .import_zip(&dirty_b64, Some(temp.path()))
        .await
        .expect("dirty import response");
    assert!(!dirty_res.passed);
    assert_eq!(dirty_res.imported_count, 0);
    assert!(!dirty_res.violations.is_empty());

    // 5. Zip Slip path-traversal entry is rejected with invalid_argument.
    let mut slip_buf = std::io::Cursor::new(Vec::<u8>::new());
    {
        let mut w = ZipWriter::new(&mut slip_buf);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        w.start_file("../escape/asset.json", opts).unwrap();
        w.write_all(b"{}").unwrap();
        w.finish().unwrap();
    }
    let slip_b64 = BASE64.encode(slip_buf.into_inner());
    let slip_err = dst_service
        .import_zip(&slip_b64, Some(temp.path()))
        .await
        .expect_err("zip slip must fail");
    assert_eq!(slip_err.code, "invalid_argument");
}

#[test]
fn quant_analysis_embedded_blueprint_parses_three_desks_with_loop_edge() {
    use crate::asset_registry::flow_blueprint::{
        DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF, parse_flow_blueprint_topology,
    };

    let topology = parse_flow_blueprint_topology(super::QUANT_ANALYSIS_FLOW_BLUEPRINT_MANIFEST)
        .expect("embedded quant-analysis blueprint parses");
    assert_eq!(topology.stages.len(), 3);
    let keys: Vec<&str> = topology
        .stages
        .iter()
        .map(|stage| stage.stage_key.as_str())
        .collect();
    assert_eq!(
        keys,
        ["data_collection", "macro_micro_analysis", "position_advice"]
    );
    assert_eq!(
        topology.stages[0].department,
        Some(api_types::Department::Research)
    );
    assert_eq!(
        topology.stages[2].department,
        Some(api_types::Department::Management)
    );

    let loop_edges: Vec<_> = topology
        .stages
        .iter()
        .flat_map(|stage| stage.edges.iter())
        .filter(|edge| edge.edge_kind == api_types::DeskStageEdgeKind::Loop)
        .collect();
    assert_eq!(loop_edges.len(), 1);
    assert_eq!(loop_edges[0].target_stage_key, "data_collection");

    assert_eq!(
        DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF,
        "local/flow_blueprint/quant-analysis@1.0.0"
    );
}

#[test]
fn flow_blueprint_parser_normalizes_exit_contracts_and_skips_malformed_entries() {
    use crate::asset_registry::flow_blueprint::parse_flow_blueprint_topology;

    let manifest = serde_json::to_string(&json!({
        "id": "local/flow_blueprint/mixed@1.0.0",
        "kind": "flow_blueprint",
        "title": "mixed",
        "summary": "mixed shapes",
        "stages": [
            {
                "stage_key": "legacy_array_contract",
                "name": "旧数组契约",
                "requires_user_gate": true,
                "exit_contract": ["01-decision.md"],
                "edges": [
                    {"target_stage_key": "", "edge_kind": "flow"},
                    {"target_stage_key": "next", "edge_kind": "teleport"},
                    {"target_stage_key": "next", "edge_kind": "flow", "requires_approval": true}
                ]
            },
            {"stage_key": "next", "name": "下一站"},
            {"name": "缺 stage_key 的坏行"}
        ]
    }))
    .expect("serialize manifest");

    let topology = parse_flow_blueprint_topology(&manifest).expect("parse mixed blueprint");
    assert_eq!(
        topology.stages.len(),
        2,
        "stage rows without stage_key are skipped"
    );

    let first = &topology.stages[0];
    // Array-shaped exit contracts normalize into the object shape and inherit the gate flag.
    assert_eq!(
        first.exit_contract["deliverables"],
        json!(["01-decision.md"])
    );
    assert_eq!(first.exit_contract["requires_user_gate"], json!(true));

    // Malformed edges are skipped entry-by-entry while valid ones survive.
    assert_eq!(first.edges.len(), 1);
    assert_eq!(first.edges[0].target_stage_key, "next");
    assert!(first.edges[0].requires_approval);

    // The second stage declared no edges, but at least one edge exists overall,
    // so no sequential synthesis kicks in.
    assert!(topology.stages[1].edges.is_empty());

    // Blueprints without any usable stages are rejected.
    let empty = parse_flow_blueprint_topology(r#"{"stages": []}"#);
    assert!(empty.is_err());
    let missing = parse_flow_blueprint_topology(r#"{"no_stages": true}"#);
    assert!(missing.is_err());
}

#[tokio::test]
async fn quant_analysis_builtin_syncs_and_default_ref_resolves_without_sync() {
    use crate::asset_registry::flow_blueprint::{
        DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF, resolve_flow_blueprint_topology,
    };

    let db = db::DBService::new_in_memory_for_tests()
        .await
        .expect("in-memory db");

    // The default ref resolves even before any asset sync ran (embedded fallback).
    let topology =
        resolve_flow_blueprint_topology(&db.pool, DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF)
            .await
            .expect("resolve default")
            .expect("embedded fallback yields topology");
    assert_eq!(topology.stages.len(), 3);

    // Unknown refs honestly resolve to None.
    let missing = resolve_flow_blueprint_topology(&db.pool, "local/flow_blueprint/nope@1.0.0")
        .await
        .expect("resolve missing");
    assert!(missing.is_none());

    // After sync the quant-analysis package is a first-class registered asset.
    let service = AssetRegistryService::new(db.pool.clone());
    let summary = service
        .sync_local_roots(&[], true)
        .await
        .expect("sync builtins");
    assert!(
        summary
            .packages
            .iter()
            .any(|pkg| pkg.id == DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF),
        "quant-analysis builtin must sync into asset_packages"
    );

    // A DB-registered override of the same ref wins over the embedded fallback.
    let override_manifest = json!({
        "schema_version": "1.0",
        "id": DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF,
        "kind": "flow_blueprint",
        "title": "本地覆盖版",
        "summary": "本地覆盖版",
        "stages": [{"stage_key": "only", "name": "唯一阶段"}]
    });
    sqlx::query("UPDATE asset_packages SET manifest_json = ? WHERE id = ?")
        .bind(serde_json::to_string(&override_manifest).expect("serialize override"))
        .bind(DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF)
        .execute(&db.pool)
        .await
        .expect("override manifest");
    let resolved =
        resolve_flow_blueprint_topology(&db.pool, DEFAULT_QUANT_ANALYSIS_FLOW_BLUEPRINT_REF)
            .await
            .expect("resolve overridden")
            .expect("override yields topology");
    assert_eq!(
        resolved.stages.len(),
        1,
        "registered rows win over the embedded fallback"
    );
}
