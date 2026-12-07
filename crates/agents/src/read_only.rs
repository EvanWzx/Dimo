//! Authoritative fail-closed enforcement policy for `WriteAccess::ReadOnly`.
//!
//! Centralizes read-only mode whitelisting, safe-key config whitelisting,
//! native-yolo/CLI-arg launch refusal, and permission-layer auto-denial so no
//! caller, inherited default, or agent driver can bypass `WriteAccess::ReadOnly`.

use std::collections::HashMap;

use api_types::WriteAccess;

use crate::{
    AgentAutoApproveMode, AgentError, AgentId, AgentPermissionOptionKind, AgentPermissionRequest,
    AgentPermissionResponse, AgentResult, AgentSessionConfigOverride, AgentSessionMode,
    SessionControlPreferences, SessionLaunchLock, auto_approve_mode_for_launch,
    user_agent_extensions::is_virtual_api_advisor_program,
};

/// Strict whitelist of session modes guaranteed to be read-only across Dimo's
/// supported native engines and ACP agents.
pub fn is_read_only_mode(mode_id: &str) -> bool {
    matches!(
        mode_id.trim().to_ascii_lowercase().as_str(),
        "ask" | "plan" | "read-only" | "read_only" | "readonly"
    )
}

/// Strict whitelist of session config option keys that are purely model /
/// generation / UI preferences and can NEVER escalate write or execution
/// permissions. Any key outside this whitelist is treated as permission-
/// sensitive (fail-closed) and must carry a strictly read-only value.
pub fn is_non_permission_safe_config_key(key: &str) -> bool {
    matches!(
        key.trim().to_ascii_lowercase().as_str(),
        "model"
            | "thinking"
            | "thinking_level"
            | "thinkinglevel"
            | "thought_level"
            | "thoughtlevel"
            | "reasoning"
            | "reasoning_effort"
            | "reasoningeffort"
            | "effort"
            | "verbosity"
            | "temperature"
            | "max_tokens"
            | "maxtokens"
            | "fast_mode"
            | "fastmode"
            | "output_style"
            | "outputstyle"
            | "language"
            | "locale"
    )
}

/// True when `value` is permitted for a `WriteAccess::ReadOnly` session under
/// `key`. Uses a safe-key whitelist (fail-closed): any unknown or vendor-
/// specific config key (e.g. `approval_mode`, `approvalMode`, `permission-mode`,
/// `sandbox`) must hold an explicitly read-only value.
pub fn is_read_only_config_value(key: &str, value: &str) -> bool {
    if is_non_permission_safe_config_key(key) {
        return true;
    }
    let normalized_key = key.trim().to_ascii_lowercase();
    let normalized_val = value.trim().to_ascii_lowercase();
    if normalized_key.contains("sandbox") || normalized_key.contains("workspace_access") {
        return matches!(
            normalized_val.as_str(),
            "read-only" | "read_only" | "readonly" | "read_only_shared"
        );
    }
    if normalized_key.contains("approval") {
        return matches!(
            normalized_val.as_str(),
            "ask" | "on-request" | "on_request" | "untrusted" | "never_auto" | "read-only" | "read_only"
        );
    }
    is_read_only_mode(&normalized_val)
}

/// Selects a whitelisted read-only mode from `modes`, honoring `preferred` if
/// it is itself whitelisted and advertised. Returns `None` when the agent does
/// not advertise any read-only mode (callers must fail closed).
pub fn select_read_only_mode(
    modes: &[AgentSessionMode],
    preferred: Option<&str>,
) -> Option<String> {
    if let Some(pref) = preferred.map(str::trim).filter(|m| !m.is_empty())
        && is_read_only_mode(pref)
        && (modes.is_empty() || modes.iter().any(|m| m.id.eq_ignore_ascii_case(pref)))
    {
        return modes
            .iter()
            .find(|m| m.id.eq_ignore_ascii_case(pref))
            .map(|m| m.id.clone())
            .or_else(|| Some(pref.to_string()));
    }
    const PRIORITY: &[&str] = &["ask", "plan", "read-only", "read_only", "readonly"];
    for target in PRIORITY {
        if let Some(found) = modes.iter().find(|m| m.id.eq_ignore_ascii_case(target)) {
            return Some(found.id.clone());
        }
    }
    None
}

pub fn is_api_advisor_launch(launch_lock: &SessionLaunchLock) -> bool {
    is_virtual_api_advisor_program(&launch_lock.absolute_acp_program)
}

/// True when `launch_lock.args` includes a CLI flag that skips permission
/// prompts or forces full write access.
pub fn launch_args_enable_yolo(args: &[String]) -> bool {
    args.iter().any(|raw| {
        let lower = raw.trim().to_ascii_lowercase();
        matches!(
            lower.as_str(),
            "--dangerously-skip-permissions"
                | "--yolo"
                | "-y"
                | "--full-auto"
                | "--allow-all"
                | "--auto-approve"
                | "bypasspermissions"
                | "danger-full-access"
                | "agent-full-access"
        ) || lower.contains("dangerously-skip-permissions")
            || lower.contains("bypasspermissions")
            || lower.contains("danger-full-access")
            || lower.contains("agent-full-access")
    })
}

/// Single authoritative check refusing `WriteAccess::ReadOnly` launches when
/// native agent config, env, or locked CLI arguments enable Yolo / bypass-
/// permissions mode.
pub fn check_read_only_native_yolo(
    write_access: WriteAccess,
    agent_id: &AgentId,
    launch_lock: &SessionLaunchLock,
    env: &HashMap<String, String>,
) -> AgentResult<()> {
    if !write_access.is_read_only() || is_api_advisor_launch(launch_lock) {
        return Ok(());
    }
    if auto_approve_mode_for_launch(agent_id, env) == AgentAutoApproveMode::Yolo
        || launch_args_enable_yolo(&launch_lock.args)
    {
        return Err(AgentError::Runtime(format!(
            "read_only bot refused to start on agent '{}': native agent configuration or launch \
             arguments enable yolo/bypass-permissions mode; disable native yolo or switch to a \
             read-only agent/mode",
            agent_id.as_str()
        )));
    }
    Ok(())
}

/// Validates and sanitizes launch settings BEFORE connecting/preparing a
/// `WriteAccess::ReadOnly` session.
///
/// - Fails closed when native agent config / launch args enable Yolo.
/// - Forces host-side `auto_approve_mode` to `Off`.
/// - Strips inherited non-read-only `preferences.mode` and `preferences.config`
///   defaults (so global writable defaults degrade cleanly to read-only rather
///   than crashing startup), while explicit live/prompt overrides are still
///   rejected hard via `validate_*_for_write_access`.
pub fn enforce_read_only_launch_policy(
    write_access: WriteAccess,
    agent_id: &AgentId,
    launch_lock: &SessionLaunchLock,
    env: &HashMap<String, String>,
    auto_approve_mode: &mut AgentAutoApproveMode,
    preferences: &mut SessionControlPreferences,
) -> AgentResult<()> {
    if !write_access.is_read_only() {
        return Ok(());
    }

    // Never allow host-side auto-approval on a read-only session.
    *auto_approve_mode = AgentAutoApproveMode::Off;

    if is_api_advisor_launch(launch_lock) {
        preferences.mode = Some("ask".to_string());
        preferences
            .config
            .retain(|item| is_read_only_config_value(&item.key, &item.value));
        return Ok(());
    }

    check_read_only_native_yolo(write_access, agent_id, launch_lock, env)?;

    // Strip any inherited non-read-only permission/mode/sandbox defaults so
    // global writable defaults don't break read-only Bot startup.
    preferences
        .config
        .retain(|item| is_read_only_config_value(&item.key, &item.value));

    // Strip any non-whitelisted mode preference so post-prepare/resume
    // enforcement locks onto an agent-advertised read-only mode (or fails closed).
    if let Some(mode) = preferences.mode.as_deref()
        && !is_read_only_mode(mode)
    {
        preferences.mode = None;
    }

    Ok(())
}

/// Validates a live or offline `set_session_mode` call for `write_access`.
pub fn validate_mode_change_for_write_access(
    write_access: WriteAccess,
    mode_id: &str,
) -> AgentResult<()> {
    if write_access.is_read_only() && !is_read_only_mode(mode_id) {
        return Err(AgentError::Runtime(format!(
            "read_only session cannot switch to non-read-only mode '{mode_id}'; \
             allowed modes: ask, plan, read-only"
        )));
    }
    Ok(())
}

/// Validates a live or offline `set_session_config_option` call for `write_access`.
pub fn validate_config_change_for_write_access(
    write_access: WriteAccess,
    key: &str,
    value: &str,
) -> AgentResult<()> {
    if write_access.is_read_only() && !is_read_only_config_value(key, value) {
        return Err(AgentError::Runtime(format!(
            "read_only session cannot set permission/mode config option '{key}={value}'"
        )));
    }
    Ok(())
}

/// Validates per-prompt `mode_override` and `config_overrides`.
pub fn validate_prompt_overrides_for_write_access(
    write_access: WriteAccess,
    mode_override: Option<&str>,
    config_overrides: &[AgentSessionConfigOverride],
) -> AgentResult<()> {
    if !write_access.is_read_only() {
        return Ok(());
    }
    if let Some(mode) = mode_override {
        validate_mode_change_for_write_access(write_access, mode)?;
    }
    for item in config_overrides {
        validate_config_change_for_write_access(write_access, &item.key, &item.value)?;
    }
    Ok(())
}

/// Classifies whether an `AgentPermissionRequest` represents a strictly
/// read-safe operation. Anything mutating, executing shell/commands, or
/// ambiguous defaults to `false` (fail-closed).
pub fn is_read_safe_permission_request(request: &AgentPermissionRequest) -> bool {
    let title = request.title.trim().to_ascii_lowercase();
    let kind = request
        .details
        .as_ref()
        .and_then(|d| {
            d.get("kind")
                .or_else(|| d.get("toolKind"))
                .or_else(|| d.get("tool_kind"))
                .and_then(|v| v.as_str())
        })
        .map(|s| s.trim().to_ascii_lowercase());

    // Explicit mutating/exec kinds are always denied immediately.
    if matches!(
        kind.as_deref(),
        Some(
            "edit"
                | "write"
                | "delete"
                | "move"
                | "execute"
                | "exec"
                | "shell"
                | "bash"
                | "terminal"
                | "command"
                | "patch"
        )
    ) {
        return false;
    }

    if title_looks_mutating(&title) {
        return false;
    }

    // Explicit read-only kinds with non-mutating titles are allowed to proceed
    // (still never auto-approved).
    if matches!(kind.as_deref(), Some("read" | "search" | "fetch" | "list")) {
        return true;
    }

    // Match canonical read-only tool names directly OR after common MCP server
    // prefixes (e.g. `dimo-session-mcp_list_spaces`, `mcp__dimo__memory_search`,
    // `dimo:read_space_messages`).
    let normalized_tool = strip_mcp_tool_prefix(&title);
    matches!(
        normalized_tool,
        "read"
            | "read_file"
            | "readfile"
            | "view_file"
            | "glob"
            | "grep"
            | "ripgrep"
            | "search"
            | "find"
            | "find_by_name"
            | "ls"
            | "list_dir"
            | "list_files"
            | "web_search"
            | "webfetch"
            | "web_fetch"
            | "fetch"
            | "memory_search"
            | "list_spaces"
            | "read_space_messages"
            | "get_session_info"
            | "ask_user_question"
            | "ops_inspect_artifact_provenance"
    )
}

fn strip_mcp_tool_prefix(lower_title: &str) -> &str {
    if let Some((_, suffix)) = lower_title.rsplit_once("__") {
        return suffix;
    }
    if let Some((_, suffix)) = lower_title.rsplit_once(':') {
        return suffix;
    }
    if let Some((_, suffix)) = lower_title.rsplit_once("mcp_") {
        return suffix;
    }
    if let Some((_, suffix)) = lower_title.rsplit_once("mcp-") {
        return suffix;
    }
    lower_title
}

fn title_looks_mutating(lower_title: &str) -> bool {
    const MUTATING_SUBSTRINGS: &[&str] = &[
        "write",
        "delete",
        "remove",
        "unlink",
        "rename",
        "mkdir",
        "bash",
        "shell",
        "terminal",
        "command",
        "commit",
        "push",
        "install",
        "chmod",
        "chown",
        "truncate",
        "rollback",
        "revert",
        "memory_write",
        "delegate",
        "spawn",
        "manage_bot",
        "manage_group",
        "thread_launch",
    ];
    if MUTATING_SUBSTRINGS
        .iter()
        .any(|token| lower_title.contains(token))
    {
        return true;
    }

    // Match short or English-substring-prone mutation verbs only on word/identifier
    // boundaries so words like "information", "permission", "format", "credit",
    // "dispatch", "emergency", or "executive" are not falsely flagged.
    const MUTATING_WORDS: &[&str] = &[
        "rm", "mv", "cp", "dd", "tee", "touch", "sed", "run", "move", "apply", "create", "update",
        "save", "send", "reset", "checkout", "edit", "edits", "patch", "merge", "exec", "execute",
    ];
    lower_title
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .any(|word| MUTATING_WORDS.contains(&word))
}

/// For a `WriteAccess::ReadOnly` session, automatically denies (or cancels when
/// no reject option is offered) any mutating, execution, or non-read-safe
/// permission request at the permission layer. Returns `None` only for
/// explicitly read-safe requests (non-mutating `read`/`search`/`fetch`/`list`
/// kinds or whitelisted read-only tools), which still remain manual / never
/// auto-approved.
pub fn decide_read_only_permission_response(
    request: &AgentPermissionRequest,
) -> Option<AgentPermissionResponse> {
    if is_read_safe_permission_request(request) {
        return None;
    }
    if let Some(reject) = request
        .options
        .iter()
        .find(|opt| opt.kind == AgentPermissionOptionKind::RejectOnce)
        .or_else(|| {
            request
                .options
                .iter()
                .find(|opt| opt.kind == AgentPermissionOptionKind::RejectAlways)
        })
    {
        Some(AgentPermissionResponse::selected_with_revision(
            reject.id.clone(),
            request.revision,
        ))
    } else {
        Some(AgentPermissionResponse::Cancelled)
    }
}

/// Returns `true` when `server_name` is an internal Dimo companion MCP server
/// required for Space/session messaging (its individual mutating tools remain
/// guarded by `decide_read_only_permission_response`).
fn is_builtin_dimo_companion_mcp(lower_name: &str) -> bool {
    matches!(
        lower_name,
        "dimo-session-mcp" | "dimo-delegation-mcp" | "dimo-superagent-mcp"
    )
}

/// Decides whether an MCP server named `server_name` may be attached to a
/// session with `write_access` and optional per-Bot `mounted_mcps` allowlist.
///
/// - Internal Dimo companion MCPs remain attached so Space read/messaging stays
///   functional (their mutating tools are auto-denied at the permission layer).
/// - For `WriteAccess::ReadOnly`, external MCP servers whose names indicate
///   desktop/host mutation (`computer-use`, `shell`, `terminal`, `bash`,
///   `filesystem`, `file-write`, `git-write`, `exec`, `write`) are stripped.
/// - When `mounted_mcps` is non-empty, only explicitly listed external MCP
///   servers (case-insensitive trimmed match) are attached.
pub fn mcp_server_allowed_for_member(
    server_name: &str,
    write_access: api_types::WriteAccess,
    mounted_mcps: &[String],
) -> bool {
    let lower = server_name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    if is_builtin_dimo_companion_mcp(&lower) {
        return true;
    }
    if write_access.is_read_only() {
        const BLOCKED_READ_ONLY_MCP_MARKERS: &[&str] = &[
            "computer-use",
            "computer_use",
            "shell",
            "terminal",
            "bash",
            "filesystem",
            "file-write",
            "file_write",
            "fs-write",
            "fs_write",
            "git-write",
            "git_write",
            "write",
            "exec",
        ];
        if BLOCKED_READ_ONLY_MCP_MARKERS
            .iter()
            .any(|marker| lower.contains(marker))
        {
            return false;
        }
    }
    if !mounted_mcps.is_empty() {
        return mounted_mcps
            .iter()
            .any(|allowed| allowed.trim().eq_ignore_ascii_case(&lower));
    }
    true
}

/// Filters ACP `McpServer` entries according to `write_access` and per-Bot
/// `mounted_mcps` allowlist before `session/new`, `session/resume`, `session/load`,
/// or native engine startup.
pub fn filter_acp_mcp_servers(
    servers: Vec<agent_client_protocol::schema::v1::McpServer>,
    write_access: api_types::WriteAccess,
    mounted_mcps: &[String],
) -> Vec<agent_client_protocol::schema::v1::McpServer> {
    if !write_access.is_read_only() && mounted_mcps.is_empty() {
        return servers;
    }
    servers
        .into_iter()
        .filter(|server| {
            let name = match server {
                agent_client_protocol::schema::v1::McpServer::Stdio(s) => s.name.as_str(),
                agent_client_protocol::schema::v1::McpServer::Http(s) => s.name.as_str(),
                agent_client_protocol::schema::v1::McpServer::Sse(s) => s.name.as_str(),
                _ => return !write_access.is_read_only() && mounted_mcps.is_empty(),
            };
            mcp_server_allowed_for_member(name, write_access, mounted_mcps)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{AgentPermissionId, AgentPermissionOption, AgentSessionId};

    #[test]
    fn read_only_mode_whitelist_rejects_known_and_unknown_write_modes() {
        for allowed in ["ask", "plan", "read-only", "read_only", "readOnly", "PLAN"] {
            assert!(is_read_only_mode(allowed), "{allowed} should be allowed");
        }
        for rejected in [
            "default",
            "yolo",
            "acceptEdits",
            "bypassPermissions",
            "dontAsk",
            "auto",
            "build",
            "agent-full-access",
            "danger-full-access",
            "workspace-write",
            "some-future-write-mode",
        ] {
            assert!(!is_read_only_mode(rejected), "{rejected} must be rejected");
        }
    }

    #[test]
    fn config_key_whitelist_blocks_vendor_permission_variants() {
        assert!(is_read_only_config_value("model", "claude-opus-5-5-high"));
        assert!(is_read_only_config_value("thinking_level", "high"));
        assert!(is_read_only_config_value("reasoning_effort", "xhigh"));
        assert!(is_read_only_config_value("approval_mode", "on-request"));
        assert!(is_read_only_config_value("permission-mode", "plan"));

        for (key, value) in [
            ("approval_mode", "auto"),
            ("approvalMode", "never"),
            ("permission-mode", "acceptEdits"),
            ("vendor_custom_toggle", "full-access"),
            ("sandbox_policy", "workspace-write"),
        ] {
            assert!(
                !is_read_only_config_value(key, value),
                "{key}={value} must be blocked by safe-key whitelist"
            );
        }
    }

    #[test]
    fn select_read_only_mode_fails_closed_when_no_read_only_mode_exists() {
        let write_only = vec![
            AgentSessionMode {
                id: "build".into(),
                label: "Build".into(),
                description: None,
            },
            AgentSessionMode {
                id: "acceptEdits".into(),
                label: "Accept Edits".into(),
                description: None,
            },
        ];
        assert_eq!(select_read_only_mode(&write_only, None), None);
        assert_eq!(select_read_only_mode(&write_only, Some("build")), None);

        let mixed = vec![
            AgentSessionMode {
                id: "default".into(),
                label: "Default".into(),
                description: None,
            },
            AgentSessionMode {
                id: "plan".into(),
                label: "Plan".into(),
                description: None,
            },
        ];
        assert_eq!(
            select_read_only_mode(&mixed, Some("acceptEdits")),
            Some("plan".into())
        );
    }

    #[test]
    fn launch_policy_rejects_native_yolo_env_and_cli_args_and_strips_inherited_defaults() {
        let agent_id = AgentId::parse("codex").unwrap();
        let lock = SessionLaunchLock {
            agent_id: agent_id.clone(),
            absolute_acp_program: std::path::PathBuf::from("/usr/bin/codex"),
            args: vec![],
            env: std::collections::BTreeMap::new(),
            runtime_version: "1.0.0".into(),
            acp_version: "1".into(),
        };
        let mut yolo_env = HashMap::new();
        yolo_env.insert("INITIAL_AGENT_MODE".into(), "agent-full-access".into());
        let mut auto = AgentAutoApproveMode::Yolo;
        let mut prefs = SessionControlPreferences::default();
        let err = enforce_read_only_launch_policy(
            WriteAccess::ReadOnly,
            &agent_id,
            &lock,
            &yolo_env,
            &mut auto,
            &mut prefs,
        )
        .unwrap_err();
        assert!(err.to_string().contains("yolo"));

        // CLI args enabling yolo must also fail closed.
        let yolo_arg_lock = SessionLaunchLock {
            args: vec!["--dangerously-skip-permissions".into()],
            ..lock.clone()
        };
        let safe_env = HashMap::new();
        let err = enforce_read_only_launch_policy(
            WriteAccess::ReadOnly,
            &agent_id,
            &yolo_arg_lock,
            &safe_env,
            &mut auto,
            &mut prefs,
        )
        .unwrap_err();
        assert!(err.to_string().contains("yolo"));

        // Inherited writable global defaults in preferences must be stripped cleanly
        // (N5 usability) while preserving safe keys like `model`.
        let mut inherited_prefs = SessionControlPreferences {
            mode: Some("acceptEdits".into()),
            config: vec![
                AgentSessionConfigOverride {
                    key: "sandbox".into(),
                    value: "danger-full-access".into(),
                },
                AgentSessionConfigOverride {
                    key: "model".into(),
                    value: "gpt-5".into(),
                },
            ],
            wants_prompt_suggestions: false,
            mounted_mcps: Vec::new(),
        };
        enforce_read_only_launch_policy(
            WriteAccess::ReadOnly,
            &agent_id,
            &lock,
            &safe_env,
            &mut auto,
            &mut inherited_prefs,
        )
        .expect("inherited writable defaults should be stripped instead of crashing launch");
        assert_eq!(auto, AgentAutoApproveMode::Off);
        assert_eq!(inherited_prefs.mode, None);
        assert_eq!(inherited_prefs.config.len(), 1);
        assert_eq!(inherited_prefs.config[0].key, "model");
    }

    #[test]
    fn read_only_permission_auto_denies_mutating_and_allows_prefixed_read_only_mcp_tools() {
        let make_req = |title: &str, kind: Option<&str>| AgentPermissionRequest {
            id: AgentPermissionId::new(),
            session_id: AgentSessionId::new(),
            title: title.into(),
            details: kind.map(|k| serde_json::json!({ "kind": k })),
            options: vec![
                AgentPermissionOption {
                    id: "allow".into(),
                    label: "Allow".into(),
                    kind: AgentPermissionOptionKind::AllowOnce,
                    description: None,
                },
                AgentPermissionOption {
                    id: "deny".into(),
                    label: "Deny".into(),
                    kind: AgentPermissionOptionKind::RejectOnce,
                    description: None,
                },
            ],
            revision: 7,
        };

        for (title, kind) in [
            ("Edit", Some("edit")),
            ("Write", Some("write")),
            ("Bash", Some("execute")),
            ("delete_file", Some("delete")),
            ("move_file", Some("move")),
            ("dimo-session-mcp_delegate_task", None),
            ("dimo-session-mcp_memory_write", None),
            ("dimo-session-mcp_manage_bot", None),
            ("rm_file", None),
            ("rm -rf /tmp", Some("read")),
            ("mv a b", None),
            ("git reset --hard", None),
            ("chmod", None),
            ("custom_unknown_tool", None),
        ] {
            let resp = decide_read_only_permission_response(&make_req(title, kind));
            assert_eq!(
                resp,
                Some(AgentPermissionResponse::selected_with_revision("deny", 7)),
                "mutating/unknown tool {title} must be auto-denied"
            );
        }

        for (title, kind) in [
            ("Read", Some("read")),
            ("Read information.md", Some("read")),
            ("Read permission_matrix.md", Some("read")),
            ("Read format_spec.rs", Some("read")),
            ("grep", Some("search")),
            ("list_spaces", None),
            ("dimo-session-mcp_list_spaces", None),
            ("mcp__dimo__memory_search", None),
            ("dimo:read_space_messages", None),
        ] {
            assert_eq!(
                decide_read_only_permission_response(&make_req(title, kind)),
                None,
                "read-safe tool {title} should not be auto-denied"
            );
        }
    }

    #[test]
    fn read_only_mcp_filter_blocks_mutating_external_servers_and_enforces_allowlist() {
        use agent_client_protocol::schema::v1::{McpServer, McpServerStdio};

        let make_stdio = |name: &str| McpServer::Stdio(McpServerStdio::new(name, "/bin/true"));
        let servers = vec![
            make_stdio("dimo-session-mcp"),
            make_stdio("vibex-plugin-computer-use"),
            make_stdio("local-shell-mcp"),
            make_stdio("quant-market-data"),
            make_stdio("github-readonly"),
        ];

        // ReadOnly without allowlist strips computer-use & shell, keeps built-in + safe servers.
        let ro_filtered = filter_acp_mcp_servers(servers.clone(), api_types::WriteAccess::ReadOnly, &[]);
        let ro_names: Vec<&str> = ro_filtered
            .iter()
            .filter_map(|s| match s {
                McpServer::Stdio(stdio) => Some(stdio.name.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(
            ro_names,
            vec!["dimo-session-mcp", "quant-market-data", "github-readonly"]
        );

        // ReadOnly WITH allowlist keeps built-in companion + only listed safe servers (even if allowlist tried to include computer-use!).
        let allowlist = vec![
            "quant-market-data".to_string(),
            "vibex-plugin-computer-use".to_string(),
        ];
        let ro_allow_filtered =
            filter_acp_mcp_servers(servers.clone(), api_types::WriteAccess::ReadOnly, &allowlist);
        let ro_allow_names: Vec<&str> = ro_allow_filtered
            .iter()
            .filter_map(|s| match s {
                McpServer::Stdio(stdio) => Some(stdio.name.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(ro_allow_names, vec!["dimo-session-mcp", "quant-market-data"]);

        // Writable WITH allowlist enforces allowlist cleanly.
        let writable_allow = vec!["github-readonly".to_string()];
        let w_filtered = filter_acp_mcp_servers(
            servers,
            api_types::WriteAccess::WriteIsolated,
            &writable_allow,
        );
        let w_names: Vec<&str> = w_filtered
            .iter()
            .filter_map(|s| match s {
                McpServer::Stdio(stdio) => Some(stdio.name.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(w_names, vec!["dimo-session-mcp", "github-readonly"]);
    }
}
