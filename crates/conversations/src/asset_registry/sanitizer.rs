use api_types::{
    AssetKind, Department, ExportSanitizeReport, ExportSanitizeSeverity, ExportSanitizeViolation,
    WriteAccess,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::member_memory::contains_secret_or_credential;

/// Parsed four-segment canonical L2 asset identifier:
/// `<namespace>/<asset_kind>/<slug>@<semver>`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct AssetPackageId {
    pub raw: String,
    pub namespace: String,
    pub kind: AssetKind,
    pub slug: String,
    pub version: String,
}

impl AssetPackageId {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        let Some((left, version)) = trimmed.split_once('@') else {
            return Err(
                "asset id must follow '<namespace>/<asset_kind>/<slug>@<semver>'".to_string(),
            );
        };
        if version.contains('@') {
            return Err("asset id must contain exactly one '@' separator".to_string());
        }
        let segments: Vec<&str> = left.split('/').collect();
        if segments.len() != 3 {
            return Err(
                "asset id must have exactly three '/' segments before '@<semver>'".to_string(),
            );
        }
        let namespace = segments[0];
        let kind_raw = segments[1];
        let slug = segments[2];

        if !is_valid_namespace(namespace) {
            return Err(
                "invalid asset namespace: must match lowercase [a-z0-9][a-z0-9._-]*".to_string(),
            );
        }
        let Some(kind) = AssetKind::parse(kind_raw) else {
            return Err(
                "invalid asset_kind: expected one of flow_blueprint, domain_pack, role, skill, mcp_pack"
                    .to_string(),
            );
        };
        if !is_valid_slug(slug) {
            return Err(
                "invalid asset slug: must match lowercase [a-z0-9][a-z0-9-]*".to_string(),
            );
        }
        if !is_valid_semver(version) {
            return Err("invalid semver: expected MAJOR.MINOR.PATCH".to_string());
        }

        Ok(Self {
            raw: trimmed.to_string(),
            namespace: namespace.to_string(),
            kind,
            slug: slug.to_string(),
            version: version.to_string(),
        })
    }
}

fn is_valid_namespace(value: &str) -> bool {
    if value.is_empty() || value.len() > 64 || value.contains("..") {
        return false;
    }
    let bytes = value.as_bytes();
    let first = bytes[0];
    let last = bytes[bytes.len() - 1];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    if !(last.is_ascii_lowercase() || last.is_ascii_digit()) {
        return false;
    }
    bytes.iter().all(|b| {
        b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(*b, b'.' | b'_' | b'-')
    })
}

fn is_valid_slug(value: &str) -> bool {
    if value.is_empty() || value.len() > 64 || value.contains("--") {
        return false;
    }
    let bytes = value.as_bytes();
    let first = bytes[0];
    let last = bytes[bytes.len() - 1];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    if !(last.is_ascii_lowercase() || last.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

fn is_valid_semver(value: &str) -> bool {
    if value.is_empty() || value.len() > 64 {
        return false;
    }
    let without_build = match value.split_once('+') {
        Some((before, build)) => {
            if build.is_empty()
                || !build
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
            {
                return false;
            }
            before
        }
        None => value,
    };
    let core = match without_build.split_once('-') {
        Some((before, pre)) => {
            if pre.is_empty()
                || !pre
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
            {
                return false;
            }
            before
        }
        None => without_build,
    };
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return false;
    }
    parts.iter().all(|part| {
        !part.is_empty()
            && part.bytes().all(|b| b.is_ascii_digit())
            && (part.len() == 1 || !part.starts_with('0'))
    })
}

pub(crate) fn is_valid_engine_tier(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return false;
    }
    trimmed
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

/// Fields that belong strictly to Layer 4 (`ProjectContext`) / Layer 5 (`Memory`)
/// or local runtime credentials and are physically prohibited in L2 `AssetPackage` manifests.
const FORBIDDEN_MANIFEST_KEYS: &[&str] = &[
    "private_rules_md",
    "constitution_paths",
    "constitution_paths_json",
    "isolated_memory_root",
    "memory_context",
    "member_memory",
    "project_id",
    "workspace_id",
    "workspace_path",
    "local_path",
    "repo_path",
    "secret_env",
    "api_key",
    "apikey",
    "secret_key",
    "signing_key",
    "encryption_key",
    "access_token",
    "auth_token",
    "private_key",
    "client_secret",
    "password",
    "passwd",
];

/// Parsed metadata extracted from a validated L2 `asset.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedAssetMetadata {
    pub id: AssetPackageId,
    pub title: String,
    pub summary: String,
    pub trigger_hint: Option<String>,
    pub engine_tier: Option<String>,
    pub persona_file: Option<String>,
}

/// Validates and extracts canonical metadata from a raw JSON manifest value.
pub fn parse_manifest_metadata(
    value: &Value,
) -> Result<ParsedAssetMetadata, Vec<ExportSanitizeViolation>> {
    let mut violations = Vec::new();
    let Some(obj) = value.as_object() else {
        violations.push(error_violation(
            "invalid_manifest",
            "$",
            "asset.json root must be a JSON object",
            "<non-object>",
        ));
        return Err(violations);
    };

    let parsed_id = match obj.get("id").and_then(Value::as_str) {
        Some(raw_id) => match AssetPackageId::parse(raw_id) {
            Ok(id) => Some(id),
            Err(err) => {
                violations.push(error_violation(
                    "invalid_asset_id",
                    "$.id",
                    &err,
                    "<invalid_asset_id>",
                ));
                None
            }
        },
        None => {
            violations.push(error_violation(
                "invalid_asset_id",
                "$.id",
                "missing required string field 'id' (<namespace>/<asset_kind>/<slug>@<semver>)",
                "<missing>",
            ));
            None
        }
    };

    let parsed_kind = match obj.get("kind").and_then(Value::as_str) {
        Some(raw_kind) => match AssetKind::parse(raw_kind) {
            Some(kind) => Some(kind),
            None => {
                violations.push(error_violation(
                    "invalid_manifest",
                    "$.kind",
                    "invalid 'kind': expected flow_blueprint, domain_pack, role, skill, or mcp_pack",
                    "<invalid_kind>",
                ));
                None
            }
        },
        None => {
            violations.push(error_violation(
                "invalid_manifest",
                "$.kind",
                "missing required string field 'kind'",
                "<missing>",
            ));
            None
        }
    };

    if let (Some(id), Some(kind)) = (&parsed_id, parsed_kind)
        && id.kind != kind
    {
        violations.push(error_violation(
            "invalid_asset_id",
            "$.kind",
            &format!(
                "manifest kind '{}' does not match asset id kind '{}'",
                kind.as_str(),
                id.kind.as_str()
            ),
            "<kind_mismatch>",
        ));
    }

    let title = obj
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if title.is_none() {
        violations.push(error_violation(
            "invalid_manifest",
            "$.title",
            "missing required non-empty string field 'title'",
            "<missing>",
        ));
    }

    let summary = obj
        .get("summary")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if summary.is_none() {
        violations.push(error_violation(
            "invalid_manifest",
            "$.summary",
            "missing required non-empty L0 summary string field 'summary'",
            "<missing>",
        ));
    }

    let trigger_hint = match obj.get("trigger_hint") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Some(_) => {
            violations.push(error_violation(
                "invalid_manifest",
                "$.trigger_hint",
                "'trigger_hint' must be a string when present",
                "<non-string>",
            ));
            None
        }
    };

    let engine_tier = match obj.get("engine_tier") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else if is_valid_engine_tier(trimmed) {
                Some(trimmed.to_string())
            } else {
                violations.push(error_violation(
                    "invalid_manifest",
                    "$.engine_tier",
                    "'engine_tier' must be a logical lowercase identifier (e.g. reasoning_review)",
                    "<invalid_engine_tier>",
                ));
                None
            }
        }
        Some(_) => {
            violations.push(error_violation(
                "invalid_manifest",
                "$.engine_tier",
                "'engine_tier' must be a string when present",
                "<non-string>",
            ));
            None
        }
    };

    if let Some(dept_val) = obj.get("department") {
        match dept_val.as_str().and_then(Department::parse) {
            Some(_) => {}
            None => violations.push(error_violation(
                "invalid_manifest",
                "$.department",
                "invalid 'department': must match canonical snake_case Department enum",
                "<invalid_department>",
            )),
        }
    }

    if let Some(write_val) = obj.get("write_access") {
        match write_val.as_str().and_then(WriteAccess::parse) {
            Some(_) => {}
            None => violations.push(error_violation(
                "invalid_manifest",
                "$.write_access",
                "invalid 'write_access': expected read_only, write_isolated, or write_serialized",
                "<invalid_write_access>",
            )),
        }
    }

    let persona_file = match obj.get("persona_file") {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.contains('/')
                || trimmed.contains('\\')
                || trimmed.contains("..")
                || trimmed.starts_with('.')
            {
                violations.push(error_violation(
                    "absolute_path",
                    "$.persona_file",
                    "'persona_file' must be a plain relative filename inside the asset package directory",
                    "<invalid_persona_file>",
                ));
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Some(_) => {
            violations.push(error_violation(
                "invalid_manifest",
                "$.persona_file",
                "'persona_file' must be a string when present",
                "<non-string>",
            ));
            None
        }
    };

    validate_stage_engine_tiers(obj, &mut violations);

    if violations.is_empty()
        && let (Some(id), Some(title), Some(summary)) = (parsed_id, title, summary)
    {
        Ok(ParsedAssetMetadata {
            id,
            title,
            summary,
            trigger_hint,
            engine_tier,
            persona_file,
        })
    } else {
        Err(violations)
    }
}

fn validate_stage_engine_tiers(
    obj: &Map<String, Value>,
    violations: &mut Vec<ExportSanitizeViolation>,
) {
    let Some(stages) = obj.get("stages").and_then(Value::as_array) else {
        return;
    };
    for (idx, stage) in stages.iter().enumerate() {
        let Some(stage_obj) = stage.as_object() else {
            continue;
        };
        if let Some(tier_val) = stage_obj.get("engine_tier")
            && !tier_val.is_null()
        {
            match tier_val.as_str() {
                Some(s) if is_valid_engine_tier(s) => {}
                Some(_) => violations.push(error_violation(
                    "invalid_manifest",
                    &format!("$.stages[{idx}].engine_tier"),
                    "stage 'engine_tier' must be a logical lowercase identifier",
                    "<invalid_engine_tier>",
                )),
                None => violations.push(error_violation(
                    "invalid_manifest",
                    &format!("$.stages[{idx}].engine_tier"),
                    "stage 'engine_tier' must be a string",
                    "<non-string>",
                )),
            }
        }
    }
}

/// Fail-closed export sanitizer that inspects ONLY Layers 1-3 manifests/personas
/// and blocks machine paths, credentials, private repo references, and Layer 4/5 fields.
pub struct ExportSanitizer;

impl ExportSanitizer {
    /// Inspects a JSON string manifest (plus optional inline persona markdown).
    pub fn sanitize_json_str(
        raw_json: &str,
        extra_texts: &[(&str, &str)],
        forbidden_terms: &[String],
    ) -> ExportSanitizeReport {
        let parsed: Value = match serde_json::from_str(raw_json) {
            Ok(v) => v,
            Err(err) => {
                return ExportSanitizeReport {
                    passed: false,
                    blocked: true,
                    asset_id: None,
                    kind: None,
                    checked_layers: vec![1, 2, 3],
                    violations: vec![error_violation(
                        "invalid_manifest",
                        "$",
                        &format!("manifest is not valid JSON: {err}"),
                        "<malformed_json>",
                    )],
                    sanitized_manifest_json: None,
                };
            }
        };
        Self::sanitize_value(&parsed, extra_texts, forbidden_terms)
    }

    /// Inspects a parsed JSON manifest value (plus optional inline persona markdown).
    pub fn sanitize_value(
        value: &Value,
        extra_texts: &[(&str, &str)],
        forbidden_terms: &[String],
    ) -> ExportSanitizeReport {
        let mut violations = Vec::new();
        let mut asset_id = None;
        let mut kind = None;

        match parse_manifest_metadata(value) {
            Ok(meta) => {
                // Only surface `asset_id` when it passed canonical parsing AND has no embedded secret.
                if detect_credential_or_secret(&meta.id.raw).is_none() {
                    asset_id = Some(meta.id.raw.clone());
                }
                kind = Some(meta.id.kind);
            }
            Err(schema_violations) => {
                // Never echo unvalidated raw `id` into the report; only emit if strictly parsed & clean.
                if let Some(raw_id) = value.get("id").and_then(Value::as_str)
                    && let Ok(parsed) = AssetPackageId::parse(raw_id)
                    && detect_credential_or_secret(&parsed.raw).is_none()
                {
                    asset_id = Some(parsed.raw);
                }
                if let Some(raw_kind) = value.get("kind").and_then(Value::as_str) {
                    kind = AssetKind::parse(raw_kind);
                }
                violations.extend(schema_violations);
            }
        }

        let normalized_terms: Vec<String> = forbidden_terms
            .iter()
            .map(|t| t.trim().to_ascii_lowercase())
            .filter(|t| t.len() >= 2)
            .collect();

        scan_json_value(value, "$", &normalized_terms, &mut violations);
        for (field_path, text) in extra_texts {
            scan_text_for_leaks(text, field_path, &normalized_terms, &mut violations);
        }

        let has_errors = violations
            .iter()
            .any(|v| v.severity == ExportSanitizeSeverity::Error);
        let sanitized_manifest_json = if !has_errors {
            serde_json::to_string_pretty(value).ok()
        } else {
            None
        };

        ExportSanitizeReport {
            passed: !has_errors,
            blocked: has_errors,
            asset_id,
            kind,
            checked_layers: vec![1, 2, 3],
            violations,
            sanitized_manifest_json,
        }
    }
}

fn normalize_identifier_to_snake(raw: &str) -> String {
    let trimmed = raw.trim();
    let mut out = String::with_capacity(trimmed.len() + 4);
    let chars: Vec<char> = trimmed.chars().collect();
    for (idx, &ch) in chars.iter().enumerate() {
        if ch == '-' || ch == ' ' {
            if !out.ends_with('_') && !out.is_empty() {
                out.push('_');
            }
        } else if ch.is_ascii_uppercase() {
            let prev_is_lower_or_digit =
                idx > 0 && (chars[idx - 1].is_ascii_lowercase() || chars[idx - 1].is_ascii_digit());
            let next_is_lower = idx + 1 < chars.len() && chars[idx + 1].is_ascii_lowercase();
            let prev_is_upper = idx > 0 && chars[idx - 1].is_ascii_uppercase();
            if (prev_is_lower_or_digit || (prev_is_upper && next_is_lower))
                && !out.ends_with('_')
                && !out.is_empty()
            {
                out.push('_');
            }
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push(ch.to_ascii_lowercase());
        }
    }
    out
}

fn safe_object_key_path_segment(key: &str, forbidden_terms: &[String]) -> String {
    let lower = key.to_ascii_lowercase();
    let has_forbidden_term = forbidden_terms.iter().any(|t| lower.contains(t));
    if detect_credential_or_secret(key).is_some()
        || detect_machine_absolute_path(key).is_some()
        || detect_private_repo_reference(key).is_some()
        || has_forbidden_term
    {
        "[<redacted_key>]".to_string()
    } else {
        format!(".{key}")
    }
}

fn scan_json_value(
    value: &Value,
    path: &str,
    forbidden_terms: &[String],
    violations: &mut Vec<ExportSanitizeViolation>,
) {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                let child_path = format!(
                    "{path}{}",
                    safe_object_key_path_segment(key, forbidden_terms)
                );
                let snake_key = normalize_identifier_to_snake(key);
                if FORBIDDEN_MANIFEST_KEYS.contains(&snake_key.as_str()) {
                    violations.push(error_violation(
                        "disallowed_field",
                        &child_path,
                        "field belongs to project-private Layer 4/5 or credentials and is prohibited in L2 AssetPackages",
                        "<disallowed_field>",
                    ));
                } else if is_secret_identifier_name(&snake_key) {
                    let has_secret_val = child
                        .as_str()
                        .is_some_and(is_non_placeholder_secret_value);
                    if has_secret_val {
                        violations.push(error_violation(
                            "credential_secret",
                            &child_path,
                            "detected secret-named manifest key with non-placeholder value; export blocked",
                            "<redacted_secret>",
                        ));
                    } else {
                        violations.push(error_violation(
                            "disallowed_field",
                            &child_path,
                            "secret-named key is prohibited in L2 AssetPackages",
                            "<disallowed_field>",
                        ));
                    }
                }
                // Also scan the key itself for embedded secrets, paths, repo URLs, or forbidden terms.
                scan_text_for_leaks(key, &child_path, forbidden_terms, violations);
                scan_json_value(child, &child_path, forbidden_terms, violations);
            }
        }
        Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                let item_path = format!("{path}[{idx}]");
                scan_json_value(item, &item_path, forbidden_terms, violations);
            }
        }
        Value::String(text) => {
            scan_text_for_leaks(text, path, forbidden_terms, violations);
        }
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
    }
}

fn scan_text_for_leaks(
    text: &str,
    field_path: &str,
    forbidden_terms: &[String],
    violations: &mut Vec<ExportSanitizeViolation>,
) {
    if text.trim().is_empty() {
        return;
    }

    if let Some(excerpt) = detect_machine_absolute_path(text) {
        violations.push(error_violation(
            "absolute_path",
            field_path,
            "detected local/machine absolute path; L2 AssetPackages must stay machine-independent",
            &excerpt,
        ));
    }

    if let Some((reason, excerpt)) = detect_credential_or_secret(text) {
        violations.push(error_violation(
            "credential_secret",
            field_path,
            &format!("detected secret or credential pattern ({reason}); export blocked"),
            &excerpt,
        ));
    }

    if let Some(excerpt) = detect_private_repo_reference(text) {
        violations.push(error_violation(
            "private_repo_ref",
            field_path,
            "detected hardcoded repository URL or git remote; use logical refs instead",
            &excerpt,
        ));
    }

    let lower = text.to_ascii_lowercase();
    for term in forbidden_terms {
        if lower.contains(term) {
            violations.push(error_violation(
                "private_repo_ref",
                field_path,
                "detected project-private forbidden identifier; strip project-specific names before export",
                "<redacted_term>",
            ));
        }
    }
}

fn detect_machine_absolute_path(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();

    for needle in [
        "file://",
        "\\\\wsl$\\",
        "\\\\wsl.localhost\\",
        "\\\\wsl\\",
        "//wsl$/",
        "//wsl.localhost/",
        "//wsl/",
    ] {
        if let Some(pos) = lower.find(needle) {
            return Some(extract_single_token_slice(text, pos, 48));
        }
    }

    const UNIX_PREFIXES: &[&str] = &[
        "/mnt/",
        "/home/",
        "/users/",
        "/root/",
        "/etc/",
        "/var/lib/",
        "/opt/",
        "/tmp/",
        "/volumes/",
        "/private/",
        "~/",
    ];
    for prefix in UNIX_PREFIXES {
        let mut search_from = 0;
        while let Some(rel) = lower[search_from..].find(prefix) {
            let pos = search_from + rel;
            let boundary_ok =
                pos == 0 || !lower.as_bytes()[pos - 1].is_ascii_alphanumeric();
            if boundary_ok {
                return Some(extract_single_token_slice(text, pos, 48));
            }
            search_from = pos + prefix.len();
        }
    }

    // Check Windows drive absolute paths like `C:\...` or `D:/...`.
    let bytes = text.as_bytes();
    for idx in 0..bytes.len().saturating_sub(2) {
        if bytes[idx].is_ascii_alphabetic()
            && bytes[idx + 1] == b':'
            && (bytes[idx + 2] == b'\\' || bytes[idx + 2] == b'/')
        {
            let boundary_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphanumeric();
            if boundary_ok {
                return Some(extract_single_token_slice(text, idx, 48));
            }
        }
    }

    None
}

/// Separator-free lowercase secret identifier suffixes so snake_case (`secret_key`),
/// camelCase (`secretKey`), kebab-case (`secret-key`), compact lowercase (`secretkey`,
/// `dbpassword`, `dbpwd`, `accesstoken`, `signingkey`, `encryptionkey`), and plural
/// forms (`credentials`, `secrets`, `tokens`, `passwords`) all match uniformly.
const COMPACT_SECRET_SUFFIXES: &[&str] = &[
    "password",
    "passwords",
    "passwd",
    "pwd",
    "secret",
    "secrets",
    "secretkey",
    "signingkey",
    "encryptionkey",
    "apikey",
    "apikeys",
    "accesskey",
    "token",
    "tokens",
    "privatekey",
    "credential",
    "credentials",
];

const SAFE_SECRET_PLACEHOLDERS: &[&str] = &[
    "null",
    "none",
    "true",
    "false",
    "required",
    "env",
    "empty",
    "unset",
    "redacted",
    "placeholder",
    "example",
];

fn is_secret_identifier_name(snake_ident: &str) -> bool {
    let compact: String = snake_ident
        .bytes()
        .filter(u8::is_ascii_alphanumeric)
        .map(|b| (b as char).to_ascii_lowercase())
        .collect();
    COMPACT_SECRET_SUFFIXES
        .iter()
        .any(|suffix| compact == *suffix || compact.ends_with(suffix))
}

fn is_non_placeholder_secret_value(raw_val: &str) -> bool {
    let cleaned = raw_val
        .trim()
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | ',' | ';' | ')' | ']' | '}'));
    let lower_clean = cleaned.to_ascii_lowercase();
    cleaned.len() >= 4
        && !cleaned.starts_with('<')
        && !cleaned.starts_with('$')
        && !cleaned.starts_with('{')
        && !SAFE_SECRET_PLACEHOLDERS.contains(&lower_clean.as_str())
}

fn detect_env_or_suffixed_secret_assignment(text: &str) -> Option<&'static str> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_alphabetic() || bytes[i] == b'_' {
            let start = i;
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'-')
            {
                i += 1;
            }
            let ident = &text[start..i];
            let snake_ident = normalize_identifier_to_snake(ident);
            if is_secret_identifier_name(&snake_ident) {
                let rest = text[i..].trim_start();
                let after_op = rest
                    .strip_prefix('=')
                    .or_else(|| rest.strip_prefix(':'))
                    .or_else(|| {
                        if rest.get(..3).is_some_and(|s| s.eq_ignore_ascii_case("is ")) {
                            Some(&rest[3..])
                        } else {
                            None
                        }
                    });
                if let Some(raw_val) = after_op {
                    let trimmed_val = raw_val.trim_start();
                    if let Some(first_word) = trimmed_val.split_whitespace().next()
                        && is_non_placeholder_secret_value(first_word)
                    {
                        return Some("env_secret_assignment");
                    }
                }
            }
        } else {
            i += 1;
        }
    }
    None
}

/// Finds the first embedded high-entropy credential prefix anywhere in `text`
/// (independent of preceding separator or letter glue: e.g. `+sk-...`, `Keysk-...`,
/// `tokenghp_...`, `OPENAI_API_KEY=sk-...`).
/// For short generic 2-letter prefixes (`sk-`, `pk-`) preceded immediately by an ASCII
/// letter, requires at least one hyphen-free segment after the prefix to be at least 9
/// bytes and contain an ASCII digit so legitimate slugs like `task-scheduler-v2` or
/// `quant-risk-model-2026` never false-positive while `Keysk-proj-1234567890abcdef` is caught.
fn find_secret_prefix_span(text: &str) -> Option<(usize, usize)> {
    // (prefix, min_len, upper_digits_only, require_digit_segment_when_glued)
    const SPECS: &[(&str, usize, bool, bool)] = &[
        ("sk-", 12, false, true),
        ("pk-", 16, false, true),
        ("ghp_", 16, false, false),
        ("gho_", 16, false, false),
        ("ghu_", 16, false, false),
        ("ghs_", 16, false, false),
        ("ghr_", 16, false, false),
        ("glpat-", 16, false, false),
        ("xoxb-", 16, false, false),
        ("xoxp-", 16, false, false),
        ("xoxa-", 16, false, false),
        ("AIza", 20, false, false),
        ("AKIA", 16, true, false),
    ];

    const MAX_SECRET_SPAN_BYTES: usize = 256;
    let bytes = text.as_bytes();
    let mut best: Option<(usize, usize)> = None;

    for &(prefix, min_len, upper_digits_only, require_digit_if_glued) in SPECS {
        let mut search_from = 0;
        while let Some(rel) = text[search_from..].find(prefix) {
            let start = search_from + rel;
            let prev_is_letter = start > 0 && bytes[start - 1].is_ascii_alphabetic();
            let scan_limit = (start + MAX_SECRET_SPAN_BYTES).min(bytes.len());
            let mut end = start + prefix.len();
            while end < scan_limit {
                let b = bytes[end];
                let ok = if upper_digits_only {
                    b.is_ascii_uppercase() || b.is_ascii_digit()
                } else {
                    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
                };
                if ok {
                    end += 1;
                } else {
                    break;
                }
            }
            let body = &bytes[start + prefix.len()..end];
            let glued_ok = !prev_is_letter
                || !require_digit_if_glued
                || body
                    .split(|b| *b == b'-')
                    .any(|seg| seg.len() >= 9 && seg.iter().any(u8::is_ascii_digit));
            if end - start >= min_len && glued_ok {
                match best {
                    Some((best_start, _)) if best_start <= start => {}
                    _ => best = Some((start, end)),
                }
                break;
            }
            search_from = start + prefix.len();
        }
    }
    best
}

fn mask_all_secret_spans(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    while cursor < text.len() {
        if let Some((rel_start, rel_end)) = find_secret_prefix_span(&text[cursor..]) {
            let abs_start = cursor + rel_start;
            let abs_end = cursor + rel_end;
            out.push_str(&text[cursor..abs_start]);
            out.push_str("<redacted_secret>");
            cursor = abs_end;
        } else {
            out.push_str(&text[cursor..]);
            break;
        }
    }
    out
}

fn detect_credential_or_secret(text: &str) -> Option<(&'static str, String)> {
    // Separator-independent substring scan for known API key / token prefixes.
    if let Some((start, end)) = find_secret_prefix_span(text) {
        return Some(("api_key_prefix", redact_secret_token(&text[start..end])));
    }

    // Check `Bearer <token>` authorization header leaks.
    let lower = text.to_ascii_lowercase();
    if let Some(pos) = lower.find("bearer ") {
        let after = text[pos + 7..].trim_start();
        if let Some(tok) = after.split_whitespace().next()
            && tok.len() >= 12
            && !tok.starts_with('<')
            && !tok.starts_with('$')
        {
            return Some((
                "bearer_token",
                format!("Bearer {}", redact_secret_token(tok)),
            ));
        }
    }

    if let Some(reason) = detect_env_or_suffixed_secret_assignment(text) {
        return Some((reason, format!("<redacted:{reason}>")));
    }

    if let Some(reason) = contains_secret_or_credential(text) {
        return Some((reason, format!("<redacted:{reason}>")));
    }

    None
}

fn detect_private_repo_reference(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    for needle in [
        "git@",
        "ssh://",
        "https://github.com/",
        "http://github.com/",
        "https://gitlab.com/",
        "http://gitlab.com/",
        "https://bitbucket.org/",
    ] {
        if let Some(pos) = lower.find(needle) {
            return Some(extract_single_token_slice(text, pos, 56));
        }
    }
    None
}

const SAFE_EXCERPT_SENTINELS: &[&str] = &[
    "<non-object>",
    "<missing>",
    "<non-string>",
    "<malformed_json>",
    "<invalid_asset_id>",
    "<invalid_kind>",
    "<kind_mismatch>",
    "<invalid_engine_tier>",
    "<invalid_department>",
    "<invalid_write_access>",
    "<invalid_persona_file>",
    "<disallowed_field>",
    "<redacted_secret>",
    "<redacted_term>",
    "<redacted:env_secret_assignment>",
    "<redacted:api_key_prefix>",
    "<redacted:private_key_block>",
    "<redacted:long_digit_sequence>",
    "<redacted:credential_assignment>",
    "<redacted:credential_assignment_zh>",
];

fn error_violation(
    rule: &str,
    field_path: &str,
    message: &str,
    matched_excerpt: &str,
) -> ExportSanitizeViolation {
    let safe_path = if detect_credential_or_secret(field_path).is_some()
        || detect_machine_absolute_path(field_path).is_some()
        || detect_private_repo_reference(field_path).is_some()
    {
        "$[<redacted_path>]".to_string()
    } else {
        field_path.to_string()
    };
    ExportSanitizeViolation {
        rule: rule.to_string(),
        field_path: safe_path,
        severity: ExportSanitizeSeverity::Error,
        message: message.to_string(),
        matched_excerpt: sanitize_excerpt(matched_excerpt, 72),
    }
}

/// Central redactor applied to EVERY excerpt emitted by `ExportSanitizer` BEFORE
/// truncation so adjacent secrets (regardless of glue separator like `&`, `+`, `.`,
/// `#`, `-`, or URLs with embedded keys) can never leak partial secret prefixes.
fn sanitize_excerpt(raw: &str, max_chars: usize) -> String {
    let clean = raw.trim().replace(['\r', '\n'], " ");
    if SAFE_EXCERPT_SENTINELS.contains(&clean.as_str()) {
        return clean;
    }
    // Step 1: Always mask all separator-independent secret spans first.
    let masked = mask_all_secret_spans(&clean);
    // Step 2: If any other credential pattern remains (Bearer / env assignment / etc.),
    // redact matching whitespace tokens or fail closed to `<redacted_secret>`.
    if detect_credential_or_secret(&masked).is_some() {
        let mut masked_words = Vec::new();
        for piece in masked.split_whitespace() {
            if detect_credential_or_secret(piece).is_some() {
                masked_words.push("<redacted_secret>".to_string());
            } else {
                masked_words.push(piece.to_string());
            }
        }
        let joined = masked_words.join(" ");
        if detect_credential_or_secret(&joined).is_some() {
            return "<redacted_secret>".to_string();
        }
        return truncate_excerpt(&joined, max_chars);
    }
    truncate_excerpt(&masked, max_chars)
}

fn redact_secret_token(token: &str) -> String {
    let chars: Vec<char> = token.chars().collect();
    if chars.len() <= 6 {
        return "***".to_string();
    }
    let head: String = chars.iter().take(3).collect();
    format!("{head}***")
}

/// Extracts the full single whitespace-delimited token starting at `byte_pos`
/// and redacts secrets BEFORE truncating so truncation can never defeat secret detection.
fn extract_single_token_slice(text: &str, byte_pos: usize, max_chars: usize) -> String {
    let safe_start = text.floor_char_boundary(byte_pos);
    let token = text[safe_start..]
        .split(|c: char| {
            c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ',' | ';' | ')' | ']' | '}')
        })
        .next()
        .unwrap_or("");
    sanitize_excerpt(token, max_chars)
}

fn truncate_excerpt(text: &str, max_chars: usize) -> String {
    let clean = text.trim().replace(['\r', '\n'], " ");
    let mut chars = clean.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}...")
    } else {
        prefix
    }
}
