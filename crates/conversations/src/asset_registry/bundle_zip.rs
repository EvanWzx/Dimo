use std::{
    collections::{BTreeMap, HashSet},
    io::{Cursor, Read, Write},
    path::{Component, Path, PathBuf},
};

use api_types::{
    AssetBundleExportItem, AssetBundleExportResult, AssetBundleImportResult, AssetKind,
    ExportSanitizeSeverity, ExportSanitizeViolation,
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use serde_json::{Value, json};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

use super::{
    AssetRegistryService, BUILTIN_SAMPLE_PACKAGES, ExportSanitizer, MAX_MANIFEST_BYTES,
    parse_manifest_metadata,
};
use crate::collaboration::CollaborationError;

const MAX_ZIP_COMPRESSED_BYTES: usize = 8 * 1024 * 1024;
const MAX_ZIP_UNCOMPRESSED_TOTAL_BYTES: usize = 16 * 1024 * 1024;
const MAX_ZIP_ENTRIES: usize = 200;

/// `(folder, sanitized manifest JSON, optional (persona file name, persona text))` per clean package.
type CleanBundleEntry = (String, String, Option<(String, String)>);

fn kind_dir_name(kind: AssetKind) -> &'static str {
    match kind {
        AssetKind::FlowBlueprint => "flow-blueprints",
        AssetKind::DomainPack => "domain-packs",
        AssetKind::Role => "roles",
        AssetKind::Skill => "skills",
        AssetKind::McpPack => "mcp-packs",
    }
}

/// Sanitizes a user-supplied export file name into a safe `.zip` basename
/// (strips paths, forbidden OS characters, and falls back to `default_slug`).
pub(crate) fn sanitize_zip_file_name(requested: Option<&str>, fallback_base: &str) -> String {
    let raw = requested.unwrap_or("").trim();
    let base_candidate = if raw.is_empty() { fallback_base } else { raw };
    let without_ext = base_candidate
        .strip_suffix(".zip")
        .or_else(|| base_candidate.strip_suffix(".ZIP"))
        .unwrap_or(base_candidate);

    let mut clean = String::new();
    for ch in without_ext.chars() {
        if ch.is_control()
            || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        {
            if !clean.ends_with('-') && !clean.is_empty() {
                clean.push('-');
            }
        } else {
            clean.push(ch);
        }
    }
    let trimmed = clean.trim_matches(|c: char| c == '.' || c == '-' || c.is_whitespace());
    let final_stem = if trimmed.is_empty() {
        "dimo-asset-bundle"
    } else {
        trimmed
    };
    let capped: String = final_stem.chars().take(96).collect();
    format!("{capped}.zip")
}

/// Resolves any co-located `persona.md` content for a registered asset package
/// (checks builtin embedded samples first, then `~/.dimo/assets` imported/local copies).
fn resolve_persona_content(
    pkg_id: &str,
    kind: AssetKind,
    slug: &str,
    persona_file: Option<&str>,
) -> Option<(String, String)> {
    let file_name = persona_file?.trim();
    if file_name.is_empty()
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains("..")
        || file_name.starts_with('.')
    {
        return None;
    }

    // 1. Check builtin embedded samples.
    for (_, raw_json, persona_md) in BUILTIN_SAMPLE_PACKAGES {
        if let Some(md) = persona_md
            && let Ok(val) = serde_json::from_str::<Value>(raw_json)
            && val.get("id").and_then(Value::as_str) == Some(pkg_id)
        {
            return Some((file_name.to_string(), (*md).to_string()));
        }
    }

    // 2. Check `~/.dimo/assets` local / imported directories.
    if let Some(home) = dirs::home_dir() {
        let base = home.join(".dimo").join("assets");
        let candidates = [
            base.join("imported")
                .join(kind_dir_name(kind))
                .join(slug)
                .join(file_name),
            base.join(kind_dir_name(kind)).join(slug).join(file_name),
        ];
        for path in candidates {
            if path.is_file()
                && let Ok(meta) = std::fs::metadata(&path)
                && meta.len() <= MAX_MANIFEST_BYTES
                && let Ok(text) = std::fs::read_to_string(&path)
            {
                return Some((file_name.to_string(), text));
            }
        }
    }

    None
}

/// Runs mandatory `ExportSanitizer` checks across every selected L2 asset and,
/// when all checks pass, builds a standard `.zip` archive containing ONLY Layers 1-3
/// (`README.md`, `bundle.json`, and `<kind>/<slug>/asset.json` + optional `persona.md`).
pub async fn export_assets_to_zip(
    service: &AssetRegistryService,
    asset_ids: &[String],
    root_asset_id: Option<&str>,
    requested_file_name: Option<&str>,
    forbidden_terms: &[String],
) -> Result<AssetBundleExportResult, CollaborationError> {
    let mut unique_ids = Vec::new();
    let mut seen = HashSet::new();
    for raw in asset_ids {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            unique_ids.push(trimmed.to_string());
        }
    }
    if unique_ids.is_empty() {
        return Err(CollaborationError::new(
            "invalid_argument",
            "at least one asset package must be selected for export",
        ));
    }

    // Load every selected asset package.
    let mut packages = Vec::with_capacity(unique_ids.len());
    for id in &unique_ids {
        let pkg = service.get_package(id).await?.ok_or_else(|| {
            CollaborationError::new("not_found", format!("asset package '{id}' not found"))
        })?;
        packages.push(pkg);
    }

    let root_id = root_asset_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(packages[0].id.as_str());
    let primary_pkg = packages
        .iter()
        .find(|p| p.id == root_id)
        .unwrap_or(&packages[0]);
    let default_base = format!("{}-v{}", primary_pkg.slug, primary_pkg.version);
    let file_name = sanitize_zip_file_name(requested_file_name, &default_base);

    let included_assets: Vec<AssetBundleExportItem> = packages
        .iter()
        .map(|pkg| AssetBundleExportItem {
            id: pkg.id.clone(),
            kind: pkg.kind,
            title: pkg.title.clone(),
            version: pkg.version.clone(),
            summary: pkg.summary.clone(),
            is_root: pkg.id == root_id,
        })
        .collect();

    // Mandatory ExportSanitizer gate across all selected manifests + persona files.
    let mut all_violations = Vec::new();
    let mut clean_entries: Vec<CleanBundleEntry> = Vec::new();

    for pkg in &packages {
        let persona_file_name = serde_json::from_str::<Value>(&pkg.manifest_json)
            .ok()
            .and_then(|v| {
                v.get("persona_file")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            });
        let persona = resolve_persona_content(
            &pkg.id,
            pkg.kind,
            &pkg.slug,
            persona_file_name.as_deref(),
        );
        let extra = match &persona {
            Some((_, text)) => vec![("$.persona_file_content", text.as_str())],
            None => Vec::new(),
        };
        let report = ExportSanitizer::sanitize_json_str(&pkg.manifest_json, &extra, forbidden_terms);
        if !report.passed {
            for mut violation in report.violations {
                violation.field_path = format!("[{}] {}", pkg.id, violation.field_path);
                all_violations.push(violation);
            }
        } else if let Some(clean_json) = report.sanitized_manifest_json {
            let folder = format!("{}/{}", kind_dir_name(pkg.kind), pkg.slug);
            clean_entries.push((folder, clean_json, persona));
        }
    }

    if !all_violations.is_empty() {
        return Ok(AssetBundleExportResult {
            passed: false,
            blocked: true,
            file_name,
            checked_layers: vec![1, 2, 3],
            included_assets,
            violations: all_violations,
            zip_base64: None,
            byte_size: 0,
        });
    }

    // Build clean in-memory ZIP bundle.
    let mut cursor = Cursor::new(Vec::<u8>::new());
    {
        let mut writer = ZipWriter::new(&mut cursor);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        let bundle_manifest = json!({
            "schema_version": "1.0",
            "bundle_name": file_name.strip_suffix(".zip").unwrap_or(&file_name),
            "checked_layers": [1, 2, 3],
            "assets": included_assets.iter().map(|item| json!({
                "id": item.id,
                "kind": item.kind.as_str(),
                "title": item.title,
                "version": item.version,
                "summary": item.summary,
            })).collect::<Vec<_>>(),
        });
        let bundle_json_bytes = serde_json::to_string_pretty(&bundle_manifest)
            .map_err(|e| CollaborationError::new("internal", e.to_string()))?;

        writer
            .start_file("bundle.json", options)
            .map_err(zip_err)?;
        writer
            .write_all(bundle_json_bytes.as_bytes())
            .map_err(io_err)?;

        let readme = render_bundle_readme(&file_name, &included_assets);
        writer
            .start_file("README.md", options)
            .map_err(zip_err)?;
        writer.write_all(readme.as_bytes()).map_err(io_err)?;

        for (folder, manifest_json, persona) in &clean_entries {
            writer
                .start_file(format!("{folder}/asset.json"), options)
                .map_err(zip_err)?;
            writer.write_all(manifest_json.as_bytes()).map_err(io_err)?;

            if let Some((persona_name, persona_text)) = persona {
                writer
                    .start_file(format!("{folder}/{persona_name}"), options)
                    .map_err(zip_err)?;
                writer.write_all(persona_text.as_bytes()).map_err(io_err)?;
            }
        }

        writer.finish().map_err(zip_err)?;
    }

    let zip_bytes = cursor.into_inner();
    let byte_size = zip_bytes.len().min(u32::MAX as usize) as u32;
    let zip_base64 = BASE64.encode(&zip_bytes);

    Ok(AssetBundleExportResult {
        passed: true,
        blocked: false,
        file_name,
        checked_layers: vec![1, 2, 3],
        included_assets,
        violations: Vec::new(),
        zip_base64: Some(zip_base64),
        byte_size,
    })
}

/// Validates and imports all sanitized L2 `AssetPackage` entries from a user-supplied
/// `.zip` archive (with Zip Slip, Zip Bomb, and `ExportSanitizer` protection).
pub async fn import_assets_from_zip(
    service: &AssetRegistryService,
    zip_base64: &str,
    persist_root_override: Option<&Path>,
) -> Result<AssetBundleImportResult, CollaborationError> {
    let trimmed = zip_base64.trim();
    if trimmed.is_empty() {
        return Err(CollaborationError::new(
            "invalid_argument",
            "zip payload must not be empty",
        ));
    }
    // Base64 expands 3 bytes into 4 chars; reject oversized payloads before decoding.
    if trimmed.len() > (MAX_ZIP_COMPRESSED_BYTES * 4 / 3) + 64 {
        return Err(CollaborationError::new(
            "invalid_argument",
            "zip archive exceeds 8 MiB size limit",
        ));
    }
    let raw_bytes = BASE64.decode(trimmed).map_err(|_| {
        CollaborationError::new("invalid_argument", "zip payload is not valid base64")
    })?;
    if raw_bytes.len() > MAX_ZIP_COMPRESSED_BYTES {
        return Err(CollaborationError::new(
            "invalid_argument",
            "zip archive exceeds 8 MiB size limit",
        ));
    }

    let mut archive = ZipArchive::new(Cursor::new(raw_bytes)).map_err(|err| {
        CollaborationError::new("invalid_argument", format!("invalid zip archive: {err}"))
    })?;
    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(CollaborationError::new(
            "invalid_argument",
            format!("zip archive contains too many entries (max {MAX_ZIP_ENTRIES})"),
        ));
    }

    // Extract safe relative text entries into memory under strict size bounds.
    let mut files: BTreeMap<PathBuf, String> = BTreeMap::new();
    let mut total_uncompressed: usize = 0;

    for idx in 0..archive.len() {
        let mut entry = archive.by_index(idx).map_err(|err| {
            CollaborationError::new("invalid_argument", format!("corrupt zip entry: {err}"))
        })?;
        if entry.is_dir() {
            continue;
        }
        let raw_name = entry.name().to_string();
        if raw_name.contains('\\') || raw_name.starts_with('/') {
            return Err(CollaborationError::new(
                "invalid_argument",
                "zip archive contains unsafe absolute or backslash entry path",
            ));
        }
        let Some(rel_path) = entry.enclosed_name() else {
            return Err(CollaborationError::new(
                "invalid_argument",
                "zip archive contains path traversal entry",
            ));
        };
        if rel_path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err(CollaborationError::new(
                "invalid_argument",
                "zip archive contains disallowed path component",
            ));
        }
        // Only read JSON/Markdown asset files; ignore OS metadata files like `__MACOSX/`.
        if rel_path
            .components()
            .next()
            .and_then(|c| c.as_os_str().to_str())
            == Some("__MACOSX")
        {
            continue;
        }
        let ext = rel_path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase());
        if !matches!(ext.as_deref(), Some("json") | Some("md")) {
            continue;
        }

        let mut buf = Vec::new();
        let limit = (MAX_MANIFEST_BYTES as usize) + 1;
        entry
            .by_ref()
            .take(limit as u64)
            .read_to_end(&mut buf)
            .map_err(io_err)?;
        if buf.len() > MAX_MANIFEST_BYTES as usize {
            return Err(CollaborationError::new(
                "invalid_argument",
                format!("zip entry '{}' exceeds 512 KiB limit", rel_path.display()),
            ));
        }
        total_uncompressed = total_uncompressed.saturating_add(buf.len());
        if total_uncompressed > MAX_ZIP_UNCOMPRESSED_TOTAL_BYTES {
            return Err(CollaborationError::new(
                "invalid_argument",
                "zip archive exceeds 16 MiB total uncompressed limit",
            ));
        }
        let text = String::from_utf8(buf).map_err(|_| {
            CollaborationError::new(
                "invalid_argument",
                format!("zip entry '{}' is not valid UTF-8", rel_path.display()),
            )
        })?;
        files.insert(rel_path, text);
    }

    // Discover all `asset.json` entries inside the ZIP.
    let manifest_paths: Vec<PathBuf> = files
        .keys()
        .filter(|path| path.file_name().and_then(|n| n.to_str()) == Some("asset.json"))
        .cloned()
        .collect();

    if manifest_paths.is_empty() {
        return Ok(AssetBundleImportResult {
            passed: false,
            imported_count: 0,
            skipped_count: 0,
            packages: service.list_packages(None, false).await?,
            violations: vec![ExportSanitizeViolation {
                rule: "invalid_manifest".to_string(),
                field_path: "$".to_string(),
                severity: ExportSanitizeSeverity::Error,
                message: "未在 ZIP 压缩包内找到任何 asset.json 资产声明文件".to_string(),
                matched_excerpt: "<missing>".to_string(),
            }],
            warnings: vec!["ZIP 中未包含有效的 asset.json 资产包目录".to_string()],
        });
    }

    // Phase 1: Validate every manifest + co-located persona file through ExportSanitizer (fail-closed).
    struct ValidatedImport {
        kind: AssetKind,
        slug: String,
        raw_json: String,
        persona: Option<(String, String)>,
    }

    let mut validated = Vec::new();
    let mut violations = Vec::new();

    for manifest_path in manifest_paths {
        let Some(raw_json) = files.get(&manifest_path) else {
            continue;
        };
        let parent_dir = manifest_path.parent().unwrap_or_else(|| Path::new(""));
        let persona_name = serde_json::from_str::<Value>(raw_json)
            .ok()
            .and_then(|v| {
                v.get("persona_file")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            });
        let persona = persona_name.and_then(|name| {
            if name.contains('/') || name.contains('\\') || name.contains("..") || name.starts_with('.') {
                return None;
            }
            let p_path = parent_dir.join(&name);
            files.get(&p_path).map(|content| (name, content.clone()))
        });
        let extra = match &persona {
            Some((_, text)) => vec![("$.persona_file_content", text.as_str())],
            None => Vec::new(),
        };

        let report = ExportSanitizer::sanitize_json_str(raw_json, &extra, &[]);
        if !report.passed {
            for mut v in report.violations {
                v.field_path = format!("[{}] {}", manifest_path.display(), v.field_path);
                violations.push(v);
            }
            continue;
        }

        let value: Value = serde_json::from_str(raw_json)
            .map_err(|e| CollaborationError::new("invalid_argument", e.to_string()))?;
        let meta = parse_manifest_metadata(&value).map_err(|errs| {
            CollaborationError::new(
                "invalid_argument",
                errs.first()
                    .map(|e| e.message.clone())
                    .unwrap_or_else(|| "invalid manifest".to_string()),
            )
        })?;
        validated.push(ValidatedImport {
            kind: meta.id.kind,
            slug: meta.id.slug,
            raw_json: raw_json.clone(),
            persona,
        });
    }

    if !violations.is_empty() {
        return Ok(AssetBundleImportResult {
            passed: false,
            imported_count: 0,
            skipped_count: violations.len().min(u32::MAX as usize) as u32,
            packages: service.list_packages(None, false).await?,
            violations,
            warnings: vec!["ZIP 内存在未通过脱敏/规范校验的资产包，已拦截本次导入".to_string()],
        });
    }

    // Phase 2: Persist clean imported files under `~/.dimo/assets/imported/` (or test override) and register in DB.
    let persist_base = persist_root_override
        .map(Path::to_path_buf)
        .or_else(|| dirs::home_dir().map(|h| h.join(".dimo").join("assets").join("imported")));

    let mut seen_ids = HashSet::new();
    let mut imported_count = 0_u32;
    let mut skipped_count = 0_u32;
    let mut warnings = Vec::new();

    for item in validated {
        if let Some(ref base) = persist_base {
            let pkg_dir = base.join(kind_dir_name(item.kind)).join(&item.slug);
            if let Err(err) = std::fs::create_dir_all(&pkg_dir)
                .and_then(|_| std::fs::write(pkg_dir.join("asset.json"), &item.raw_json))
                .and_then(|_| {
                    if let Some((ref p_name, ref p_text)) = item.persona {
                        std::fs::write(pkg_dir.join(p_name), p_text)
                    } else {
                        Ok(())
                    }
                })
            {
                warnings.push(format!("磁盘落盘警告 ({}): {err}", item.slug));
            }
        }

        let source_uri = format!("imported://{}/{}/asset.json", kind_dir_name(item.kind), item.slug);
        match service
            .ingest_manifest_str(
                &source_uri,
                &item.raw_json,
                item.persona.as_ref().map(|(_, t)| t.as_str()),
                &mut seen_ids,
            )
            .await
        {
            Ok(true) => imported_count += 1,
            Ok(false) => skipped_count += 1,
            Err(msg) => {
                skipped_count += 1;
                warnings.push(msg);
            }
        }
    }

    let packages = service.list_packages(None, false).await?;
    Ok(AssetBundleImportResult {
        passed: true,
        imported_count,
        skipped_count,
        packages,
        violations: Vec::new(),
        warnings,
    })
}

fn render_bundle_readme(file_name: &str, assets: &[AssetBundleExportItem]) -> String {
    let mut lines = vec![
        format!("# Dimo Asset Bundle — {file_name}"),
        String::new(),
        "本压缩包已通过 Dimo `ExportSanitizer` 脱敏安检（仅包含可复用的 Layer 1–3 声明，不含本机路径、密钥、项目私有上下文或动态记忆）。".to_string(),
        String::new(),
        "## 包含资产清单".to_string(),
        String::new(),
    ];
    for item in assets {
        let marker = if item.is_root { "（主包）" } else { "" };
        lines.push(format!(
            "- **{}**{} (`{}` · `{}` · v{}): {}",
            item.title,
            marker,
            item.kind.as_str(),
            item.id,
            item.version,
            item.summary
        ));
    }
    lines.push(String::new());
    lines.join("\n")
}

fn zip_err(err: zip::result::ZipError) -> CollaborationError {
    CollaborationError::new("internal", format!("zip error: {err}"))
}

fn io_err(err: std::io::Error) -> CollaborationError {
    CollaborationError::new("internal", format!("io error: {err}"))
}
