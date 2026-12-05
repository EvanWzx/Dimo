//! Local L2 `AssetPackage` registry, `ExportSanitizer`, and `DomainPack` L0/L1
//! progressive-disclosure resolver (Iteration I3).

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

use api_types::{
    AssetBundleExportResult, AssetBundleImportResult, AssetKind, AssetPackageSyncSummary,
    AssetPackageView, ExportSanitizeReport,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;

use crate::collaboration::{
    CollaborationError, load_member_profile, load_member_session_config,
};

pub mod bundle_zip;
pub mod flow_blueprint;
pub mod sanitizer;
pub use sanitizer::{AssetPackageId, ExportSanitizer, ParsedAssetMetadata, parse_manifest_metadata};

const MAX_MANIFEST_BYTES: u64 = 512 * 1024;

/// Embedded manifest of the canonical `quant-analysis` 3-Desk sample `FlowBlueprint`
/// (single source of truth lives in `assets/firm-packages/`; included once here).
pub(crate) const QUANT_ANALYSIS_FLOW_BLUEPRINT_MANIFEST: &str =
    include_str!("../../../../assets/firm-packages/flow-blueprints/quant-analysis/asset.json");

/// Builtin sanitized `quant-analysis` sample L2 packages embedded at compile time
/// so packaged desktop apps always have working 5-kind samples even without
/// pointing at the source checkout.
const BUILTIN_SAMPLE_PACKAGES: &[(&str, &str, Option<&str>)] = &[
    (
        "builtin://firm-packages/flow-blueprints/quant-analysis/asset.json",
        QUANT_ANALYSIS_FLOW_BLUEPRINT_MANIFEST,
        None,
    ),
    (
        "builtin://firm-packages/flow-blueprints/quant-multi-model-dev/asset.json",
        include_str!("../../../../assets/firm-packages/flow-blueprints/quant-multi-model-dev/asset.json"),
        None,
    ),
    (
        "builtin://firm-packages/domain-packs/quant-risk-guard/asset.json",
        include_str!("../../../../assets/firm-packages/domain-packs/quant-risk-guard/asset.json"),
        None,
    ),
    (
        "builtin://firm-packages/roles/quant-architect/asset.json",
        include_str!("../../../../assets/firm-packages/roles/quant-architect/asset.json"),
        Some(include_str!(
            "../../../../assets/firm-packages/roles/quant-architect/persona.md"
        )),
    ),
    (
        "builtin://firm-packages/roles/independent-reviewer/asset.json",
        include_str!("../../../../assets/firm-packages/roles/independent-reviewer/asset.json"),
        Some(include_str!(
            "../../../../assets/firm-packages/roles/independent-reviewer/persona.md"
        )),
    ),
    (
        "builtin://firm-packages/skills/factor-backtest-audit/asset.json",
        include_str!("../../../../assets/firm-packages/skills/factor-backtest-audit/asset.json"),
        None,
    ),
    (
        "builtin://firm-packages/mcp-packs/readonly-market-research/asset.json",
        include_str!("../../../../assets/firm-packages/mcp-packs/readonly-market-research/asset.json"),
        None,
    ),
];

/// Compact L0/L1 progressive-disclosure summary injected into Layer 3 context
/// for each mounted `DomainPack` (keeps prompt footprint minimal across all Agents).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DomainPackL0L1Summary {
    pub id: String,
    pub title: String,
    pub summary_l0: String,
    pub trigger_hint_l1: Option<String>,
    pub skill_refs: Vec<String>,
    pub mcp_tags: Vec<String>,
    pub checklist_count: usize,
}

/// Request payload for `asset.package.export` (dry-run sanitized export verification).
#[derive(Debug, Clone, Default)]
pub struct DryRunExportRequest {
    pub asset_id: Option<String>,
    pub member_id: Option<String>,
    pub manifest_json: Option<String>,
    pub forbidden_terms: Vec<String>,
}

/// Pool-backed local L2 `AssetPackage` registry service.
#[derive(Clone)]
pub struct AssetRegistryService {
    pool: SqlitePool,
}

impl AssetRegistryService {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    /// Lists packages from `asset_packages`. If the table is empty, automatically
    /// runs an initial sync of builtin samples + default local roots.
    pub async fn list_packages(
        &self,
        kind: Option<AssetKind>,
        enabled_only: bool,
    ) -> Result<Vec<AssetPackageView>, CollaborationError> {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM asset_packages")
            .fetch_one(&self.pool)
            .await
            .map_err(db_err)?;
        if count == 0 {
            let _ = self.sync_local_roots(&[], true).await?;
        }
        self.query_packages(kind, enabled_only).await
    }

    pub async fn get_package(
        &self,
        id: &str,
    ) -> Result<Option<AssetPackageView>, CollaborationError> {
        let id = id.trim();
        if id.is_empty() {
            return Ok(None);
        }
        let row = sqlx::query_as::<_, AssetPackageRow>(
            r#"SELECT id, kind, namespace, slug, version, title, summary, trigger_hint,
                      engine_tier, source_uri, manifest_json, enabled, digest, updated_at
               FROM asset_packages
               WHERE id = ?
               LIMIT 1"#,
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_err)?;
        Ok(row.and_then(|r| r.into_view()))
    }

    pub async fn set_enabled(
        &self,
        id: &str,
        enabled: bool,
    ) -> Result<AssetPackageView, CollaborationError> {
        let id = id.trim();
        let res = sqlx::query(
            "UPDATE asset_packages SET enabled = ?, updated_at = datetime('now') WHERE id = ?",
        )
        .bind(if enabled { 1_i64 } else { 0_i64 })
        .bind(id)
        .execute(&self.pool)
        .await
        .map_err(db_err)?;
        if res.rows_affected() == 0 {
            return Err(CollaborationError::new(
                "not_found",
                format!("asset package '{id}' not found"),
            ));
        }
        self.get_package(id)
            .await?
            .ok_or_else(|| CollaborationError::new("not_found", format!("asset package '{id}' not found")))
    }

    /// Scans builtin sample packages (when `include_builtins` is true) plus
    /// default local directories (`~/.dimo/assets`, optional `DIMO_ASSET_PACKAGES_DIR`,
    /// and caller-provided `extra_roots`), validates each manifest through
    /// `ExportSanitizer`, and upserts valid entries into `asset_packages`.
    pub async fn sync_local_roots(
        &self,
        extra_roots: &[PathBuf],
        include_builtins: bool,
    ) -> Result<AssetPackageSyncSummary, CollaborationError> {
        let mut scanned_roots = Vec::new();
        let mut synced_count = 0_u32;
        let mut skipped_count = 0_u32;
        let mut warnings = Vec::new();
        let mut seen_ids = HashSet::new();

        // 1. Scan user/custom filesystem roots first so local overrides win over builtins.
        let mut roots = Vec::new();
        for root in extra_roots {
            if !roots.contains(root) {
                roots.push(root.clone());
            }
        }
        if extra_roots.is_empty() {
            for default_root in default_local_asset_roots() {
                if !roots.contains(&default_root) {
                    roots.push(default_root);
                }
            }
        }

        for root in roots {
            if !root.exists() || !root.is_dir() {
                continue;
            }
            scanned_roots.push(root.display().to_string());
            let manifests = discover_manifest_files(&root);
            for manifest_path in manifests {
                match self
                    .ingest_manifest_file(&manifest_path, &mut seen_ids)
                    .await
                {
                    Ok(true) => synced_count += 1,
                    Ok(false) => skipped_count += 1,
                    Err(msg) => {
                        skipped_count += 1;
                        warnings.push(msg);
                    }
                }
            }
        }

        // 2. Seed builtin sanitized quant-analysis sample packages if not overridden locally.
        if include_builtins {
            scanned_roots.push("builtin://firm-packages".to_string());
            for (source_uri, raw_json, persona_md) in BUILTIN_SAMPLE_PACKAGES {
                match self
                    .ingest_manifest_str(source_uri, raw_json, *persona_md, &mut seen_ids)
                    .await
                {
                    Ok(true) => synced_count += 1,
                    Ok(false) => {}
                    Err(msg) => {
                        skipped_count += 1;
                        warnings.push(msg);
                    }
                }
            }
        }

        let packages = self.query_packages(None, false).await?;
        Ok(AssetPackageSyncSummary {
            scanned_roots,
            synced_count,
            skipped_count,
            warnings,
            packages,
        })
    }

    /// Runs fail-closed `ExportSanitizer` verification for one of three sources:
    /// 1. Raw `manifest_json` draft (e.g. interactive dry-run / I10 promotion candidate),
    /// 2. Existing registered `asset_id` in `asset_packages`,
    /// 3. Live Bot `member_id` (strictly reading ONLY Layer 1 Role + Layer 3 Loadout;
    ///    Layer 4 `ProjectContext` and Layer 5 `Memory` are physically never read).
    pub async fn dry_run_export(
        &self,
        request: DryRunExportRequest,
    ) -> Result<ExportSanitizeReport, CollaborationError> {
        if let Some(raw_json) = request
            .manifest_json
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok(ExportSanitizer::sanitize_json_str(
                raw_json,
                &[],
                &request.forbidden_terms,
            ));
        }

        if let Some(asset_id) = request
            .asset_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let pkg = self.get_package(asset_id).await?.ok_or_else(|| {
                CollaborationError::new("not_found", format!("asset package '{asset_id}' not found"))
            })?;
            return Ok(ExportSanitizer::sanitize_json_str(
                &pkg.manifest_json,
                &[],
                &request.forbidden_terms,
            ));
        }

        if let Some(member_id) = request
            .member_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return self
                .dry_run_export_member_role(member_id, &request.forbidden_terms)
                .await;
        }

        Err(CollaborationError::new(
            "invalid_argument",
            "provide one of 'assetId', 'memberId', or 'manifestJson' for dry-run export",
        ))
    }

    /// Exports one or more selected L2 assets into a sanitized `.zip` archive
    /// (runs mandatory `ExportSanitizer` check before packaging).
    pub async fn export_zip(
        &self,
        asset_ids: &[String],
        root_asset_id: Option<&str>,
        requested_file_name: Option<&str>,
        forbidden_terms: &[String],
    ) -> Result<AssetBundleExportResult, CollaborationError> {
        bundle_zip::export_assets_to_zip(
            self,
            asset_ids,
            root_asset_id,
            requested_file_name,
            forbidden_terms,
        )
        .await
    }

    /// Validates and registers all sanitized L2 assets inside a `.zip` archive.
    pub async fn import_zip(
        &self,
        zip_base64: &str,
        persist_root_override: Option<&Path>,
    ) -> Result<AssetBundleImportResult, CollaborationError> {
        bundle_zip::import_assets_from_zip(self, zip_base64, persist_root_override).await
    }

    /// Exports a candidate L2 `role` manifest from a live Bot using ONLY Layer 1
    /// (`persona_prompt`) and Layer 3 (`department`, `write_access`, `mounted_*`).
    /// Layer 4 (`project_contexts`) and Layer 5 (`member_memory`) are NEVER queried.
    async fn dry_run_export_member_role(
        &self,
        member_id: &str,
        forbidden_terms: &[String],
    ) -> Result<ExportSanitizeReport, CollaborationError> {
        let profile = load_member_profile(&self.pool, member_id).await?;
        let name: String = sqlx::query_scalar(
            "SELECT name FROM collaboration_members WHERE id = ? LIMIT 1",
        )
        .bind(member_id)
        .fetch_optional(&self.pool)
        .await
        .map_err(db_err)?
        .unwrap_or_else(|| member_id.to_string());

        let persona_prompt = load_member_session_config(&self.pool, member_id)
            .await?
            .and_then(|cfg| cfg.persona_prompt)
            .unwrap_or_default();

        let slug = slugify_member_name(&name, member_id);
        let id = format!("local/role/{slug}@1.0.0");
        let summary = if persona_prompt.trim().is_empty() {
            format!("{} ({}) 岗位原型模板", name.trim(), profile.department.as_str())
        } else {
            persona_prompt
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .map(|line| line.chars().take(120).collect::<String>())
                .unwrap_or_else(|| format!("{} 岗位原型模板", name.trim()))
        };

        let mut candidate = json!({
            "schema_version": "1.0",
            "id": id,
            "kind": "role",
            "title": name.trim(),
            "summary": summary,
            "department": profile.department.as_str(),
            "write_access": profile.write_access.as_str(),
            "domain_pack_refs": profile.mounted_domain_packs,
            "skill_refs": profile.mounted_skills,
            "mcp_tags": profile.mounted_mcps,
            "persona_prompt": persona_prompt.trim(),
        });
        if let Some(tier) = profile.engine_profile_id.as_deref()
            && sanitizer::is_valid_engine_tier(tier)
            && let Some(obj) = candidate.as_object_mut()
        {
            obj.insert(
                "engine_tier".to_string(),
                Value::String(tier.trim().to_string()),
            );
        }

        Ok(ExportSanitizer::sanitize_value(
            &candidate,
            &[],
            forbidden_terms,
        ))
    }

    async fn ingest_manifest_file(
        &self,
        manifest_path: &Path,
        seen_ids: &mut HashSet<String>,
    ) -> Result<bool, String> {
        let meta = std::fs::metadata(manifest_path)
            .map_err(|e| format!("failed to stat {}: {e}", manifest_path.display()))?;
        if meta.len() > MAX_MANIFEST_BYTES {
            return Err(format!(
                "skipped {}: manifest exceeds {} bytes limit",
                manifest_path.display(),
                MAX_MANIFEST_BYTES
            ));
        }
        let raw_json = std::fs::read_to_string(manifest_path)
            .map_err(|e| format!("failed to read {}: {e}", manifest_path.display()))?;

        // Optionally load co-located `persona_file` for sanitizer validation without
        // allowing path traversal outside the package directory.
        let mut persona_content: Option<String> = None;
        if let Ok(val) = serde_json::from_str::<Value>(&raw_json)
            && let Some(persona_name) = val.get("persona_file").and_then(Value::as_str)
            && !persona_name.trim().is_empty()
            && !persona_name.contains('/')
            && !persona_name.contains('\\')
            && !persona_name.contains("..")
            && let Some(parent) = manifest_path.parent()
        {
            let candidate_path = parent.join(persona_name.trim());
            if candidate_path.is_file() {
                let canon_parent = parent.canonicalize().ok();
                let canon_file = candidate_path.canonicalize().ok();
                if let (Some(cp), Some(cf)) = (canon_parent, canon_file)
                    && cf.starts_with(&cp)
                    && let Ok(pmeta) = std::fs::metadata(&cf)
                    && pmeta.len() <= MAX_MANIFEST_BYTES
                    && let Ok(text) = std::fs::read_to_string(&cf)
                {
                    persona_content = Some(text);
                }
            }
        }

        let source_uri = format!("local://{}", manifest_path.file_name().and_then(|s| s.to_str()).unwrap_or("asset.json"));
        self.ingest_manifest_str(&source_uri, &raw_json, persona_content.as_deref(), seen_ids)
            .await
    }

    async fn ingest_manifest_str(
        &self,
        source_uri: &str,
        raw_json: &str,
        persona_md: Option<&str>,
        seen_ids: &mut HashSet<String>,
    ) -> Result<bool, String> {
        let extra = match persona_md {
            Some(text) => vec![("$.persona_file_content", text)],
            None => Vec::new(),
        };
        let report = ExportSanitizer::sanitize_json_str(raw_json, &extra, &[]);
        if !report.passed {
            let first_reason = report
                .violations
                .first()
                .map(|v| format!("[{}] {}: {}", v.rule, v.field_path, v.message))
                .unwrap_or_else(|| "sanitization failed".to_string());
            return Err(format!("rejected {source_uri}: {first_reason}"));
        }

        let value: Value = serde_json::from_str(raw_json)
            .map_err(|e| format!("invalid JSON in {source_uri}: {e}"))?;
        let parsed = parse_manifest_metadata(&value).map_err(|errs| {
            errs.first()
                .map(|v| v.message.clone())
                .unwrap_or_else(|| "invalid manifest".to_string())
        })?;

        if !seen_ids.insert(parsed.id.raw.clone()) {
            return Ok(false);
        }

        let canonical_json =
            serde_json::to_string_pretty(&value).unwrap_or_else(|_| raw_json.to_string());
        let digest = sha256_hex(&canonical_json);

        sqlx::query(
            r#"INSERT INTO asset_packages (
                   id, kind, namespace, slug, version, title, summary, trigger_hint,
                   engine_tier, source_uri, manifest_json, enabled, digest, updated_at
               )
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                   kind = excluded.kind,
                   namespace = excluded.namespace,
                   slug = excluded.slug,
                   version = excluded.version,
                   title = excluded.title,
                   summary = excluded.summary,
                   trigger_hint = excluded.trigger_hint,
                   engine_tier = excluded.engine_tier,
                   source_uri = excluded.source_uri,
                   manifest_json = excluded.manifest_json,
                   digest = excluded.digest,
                   updated_at = datetime('now')"#,
        )
        .bind(&parsed.id.raw)
        .bind(parsed.id.kind.as_str())
        .bind(&parsed.id.namespace)
        .bind(&parsed.id.slug)
        .bind(&parsed.id.version)
        .bind(&parsed.title)
        .bind(&parsed.summary)
        .bind(parsed.trigger_hint.as_deref())
        .bind(parsed.engine_tier.as_deref())
        .bind(source_uri)
        .bind(&canonical_json)
        .bind(&digest)
        .execute(&self.pool)
        .await
        .map_err(|e| format!("failed to upsert {}: {e}", parsed.id.raw))?;

        Ok(true)
    }

    async fn query_packages(
        &self,
        kind: Option<AssetKind>,
        enabled_only: bool,
    ) -> Result<Vec<AssetPackageView>, CollaborationError> {
        let rows: Vec<AssetPackageRow> = match (kind, enabled_only) {
            (Some(k), true) => {
                sqlx::query_as(
                    r#"SELECT id, kind, namespace, slug, version, title, summary, trigger_hint,
                              engine_tier, source_uri, manifest_json, enabled, digest, updated_at
                       FROM asset_packages
                       WHERE kind = ? AND enabled = 1
                       ORDER BY kind ASC, slug ASC, version DESC"#,
                )
                .bind(k.as_str())
                .fetch_all(&self.pool)
                .await
                .map_err(db_err)?
            }
            (Some(k), false) => {
                sqlx::query_as(
                    r#"SELECT id, kind, namespace, slug, version, title, summary, trigger_hint,
                              engine_tier, source_uri, manifest_json, enabled, digest, updated_at
                       FROM asset_packages
                       WHERE kind = ?
                       ORDER BY kind ASC, slug ASC, version DESC"#,
                )
                .bind(k.as_str())
                .fetch_all(&self.pool)
                .await
                .map_err(db_err)?
            }
            (None, true) => {
                sqlx::query_as(
                    r#"SELECT id, kind, namespace, slug, version, title, summary, trigger_hint,
                              engine_tier, source_uri, manifest_json, enabled, digest, updated_at
                       FROM asset_packages
                       WHERE enabled = 1
                       ORDER BY kind ASC, slug ASC, version DESC"#,
                )
                .fetch_all(&self.pool)
                .await
                .map_err(db_err)?
            }
            (None, false) => {
                sqlx::query_as(
                    r#"SELECT id, kind, namespace, slug, version, title, summary, trigger_hint,
                              engine_tier, source_uri, manifest_json, enabled, digest, updated_at
                       FROM asset_packages
                       ORDER BY kind ASC, slug ASC, version DESC"#,
                )
                .fetch_all(&self.pool)
                .await
                .map_err(db_err)?
            }
        };

        let mut views: Vec<AssetPackageView> =
            rows.into_iter().filter_map(AssetPackageRow::into_view).collect();
        views.sort_by(|a, b| {
            a.kind
                .as_str()
                .cmp(b.kind.as_str())
                .then_with(|| a.slug.cmp(&b.slug))
                .then_with(|| semver_sort_key(&b.version).cmp(&semver_sort_key(&a.version)))
        });
        Ok(views)
    }
}

/// Resolves compact L0/L1 progressive-disclosure summaries for mounted
/// `DomainPack` IDs so Layer 3 injects only concise index cards (never raw full docs).
/// Explicitly disabled packages (`enabled = 0`) are excluded from Layer 3 injection.
pub async fn resolve_domain_pack_summaries(
    pool: &SqlitePool,
    pack_ids: &[String],
) -> Result<Vec<DomainPackL0L1Summary>, CollaborationError> {
    if pack_ids.is_empty() {
        return Ok(Vec::new());
    }
    let service = AssetRegistryService::new(pool.clone());
    let all_packs = service
        .list_packages(Some(AssetKind::DomainPack), false)
        .await?;
    let by_id: HashMap<&str, &AssetPackageView> = all_packs
        .iter()
        .map(|pkg| (pkg.id.as_str(), pkg))
        .collect();
    // Prefer the highest semantic version (`major.minor.patch`) among enabled packages
    // for a bare slug, falling back to the highest disabled version only if none are enabled.
    let mut by_slug: HashMap<&str, &AssetPackageView> = HashMap::new();
    for pkg in &all_packs {
        by_slug
            .entry(pkg.slug.as_str())
            .and_modify(|existing| {
                if (!existing.enabled && pkg.enabled)
                    || (existing.enabled == pkg.enabled
                        && semver_sort_key(&pkg.version) > semver_sort_key(&existing.version))
                {
                    *existing = pkg;
                }
            })
            .or_insert(pkg);
    }

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in pack_ids {
        let trimmed = raw.trim();
        if trimmed.is_empty() || !seen.insert(trimmed.to_string()) {
            continue;
        }
        if let Some(pkg) = by_id.get(trimmed).or_else(|| by_slug.get(trimmed)) {
            if !pkg.enabled {
                // Respect disabled status: do not inject disabled DomainPacks into Layer 3.
                continue;
            }
            let (skill_refs, mcp_tags, checklist_count) =
                extract_domain_pack_refs(&pkg.manifest_json);
            out.push(DomainPackL0L1Summary {
                id: pkg.id.clone(),
                title: pkg.title.clone(),
                summary_l0: pkg.summary.clone(),
                trigger_hint_l1: pkg.trigger_hint.clone(),
                skill_refs,
                mcp_tags,
                checklist_count,
            });
        } else {
            out.push(DomainPackL0L1Summary {
                id: trimmed.to_string(),
                title: trimmed.to_string(),
                summary_l0: "已挂载领域包引用（未在本地资产库匹配到清单）".to_string(),
                trigger_hint_l1: None,
                skill_refs: Vec::new(),
                mcp_tags: Vec::new(),
                checklist_count: 0,
            });
        }
    }
    Ok(out)
}

fn extract_domain_pack_refs(manifest_json: &str) -> (Vec<String>, Vec<String>, usize) {
    let Ok(val) = serde_json::from_str::<Value>(manifest_json) else {
        return (Vec::new(), Vec::new(), 0);
    };
    let read_list = |key: &str| -> Vec<String> {
        val.get(key)
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    };
    let skill_refs = read_list("skill_refs");
    let mcp_tags = read_list("mcp_tags");
    let checklist_count = val
        .get("checklist")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    (skill_refs, mcp_tags, checklist_count)
}

#[derive(sqlx::FromRow)]
struct AssetPackageRow {
    id: String,
    kind: String,
    namespace: String,
    slug: String,
    version: String,
    title: String,
    summary: String,
    trigger_hint: Option<String>,
    engine_tier: Option<String>,
    source_uri: String,
    manifest_json: String,
    enabled: i64,
    digest: String,
    updated_at: Option<String>,
}

impl AssetPackageRow {
    fn into_view(self) -> Option<AssetPackageView> {
        let kind = AssetKind::parse(&self.kind)?;
        Some(AssetPackageView {
            id: self.id,
            kind,
            namespace: self.namespace,
            slug: self.slug,
            version: self.version,
            title: self.title,
            summary: self.summary,
            trigger_hint: self.trigger_hint,
            engine_tier: self.engine_tier,
            source_uri: self.source_uri,
            enabled: self.enabled != 0,
            digest: self.digest,
            manifest_json: self.manifest_json,
            updated_at: self.updated_at,
        })
    }
}

fn default_local_asset_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(explicit) = std::env::var("DIMO_ASSET_PACKAGES_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            roots.push(PathBuf::from(trimmed));
        }
    }
    if let Some(home) = dirs::home_dir() {
        roots.push(home.join(".dimo").join("assets"));
    }
    roots
}

fn discover_manifest_files(root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    collect_manifests_recursive(root, 0, 4, &mut found);
    found.sort();
    found
}

fn collect_manifests_recursive(
    dir: &Path,
    depth: usize,
    max_depth: usize,
    out: &mut Vec<PathBuf>,
) {
    if depth > max_depth {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_file() && path.file_name().and_then(|n| n.to_str()) == Some("asset.json") {
            out.push(path);
        } else if file_type.is_dir() {
            collect_manifests_recursive(&path, depth + 1, max_depth, out);
        }
    }
}

fn slugify_member_name(name: &str, fallback_id: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !out.is_empty() && !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if !trimmed.is_empty() && trimmed.len() <= 48 {
        return trimmed;
    }
    let fallback: String = fallback_id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(12)
        .collect::<String>()
        .to_ascii_lowercase();
    if fallback.is_empty() {
        "bot-role".to_string()
    } else {
        format!("bot-{fallback}")
    }
}

fn semver_sort_key(version: &str) -> (u64, u64, u64, bool) {
    let without_build = version.split_once('+').map(|(v, _)| v).unwrap_or(version);
    let (core, is_stable) = match without_build.split_once('-') {
        Some((v, _)) => (v, false),
        None => (without_build, true),
    };
    let mut parts = core.split('.');
    let major = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let minor = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    (major, minor, patch, is_stable)
}

fn sha256_hex(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn db_err(error: sqlx::Error) -> CollaborationError {
    CollaborationError::new("database_error", error.to_string())
}

#[cfg(test)]
mod tests;
