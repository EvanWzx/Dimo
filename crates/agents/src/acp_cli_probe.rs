//! Isolated ACP CLI inspection probe for user-declared `local_cli` agents.
//!
//! Keeps subprocess spawning and lightweight JSON-RPC `initialize` /
//! `session/new` discovery completely decoupled from session runners.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use api_types::{LocalAcpCliProbeRequest, LocalAcpCliProbeView};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use workspace_utils::process::{
    group_spawn_no_window_with_job, kill_process_group, new_hidden_tokio_command,
    run_command_output_with_timeout,
};

const VERSION_TIMEOUT: Duration = Duration::from_secs(3);
const ACP_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(6);
const ACP_SESSION_TIMEOUT: Duration = Duration::from_secs(6);

#[derive(Debug, Default)]
struct AcpProbeSessionSummary {
    protocol_version: Option<String>,
    display_name: Option<String>,
    version: Option<String>,
    modes: Vec<String>,
    models: Vec<String>,
    authentication_required: bool,
}

pub async fn probe_local_acp_cli(
    request: LocalAcpCliProbeRequest,
) -> Result<LocalAcpCliProbeView, String> {
    let resolved_path = resolve_local_cli_executable(&request.command).await?;
    let version = probe_cli_version(&resolved_path).await;
    let env_map: BTreeMap<String, String> = request
        .environment
        .into_iter()
        .filter(|item| !item.name.trim().is_empty())
        .map(|item| (item.name.trim().to_string(), item.value))
        .collect();

    let is_qoder = qoder_cli_command(&resolved_path);
    let candidate_arg_sets: Vec<Vec<String>> = if request.args.is_empty() {
        if is_qoder {
            vec![vec!["--acp".to_string()]]
        } else {
            vec![vec!["acp".to_string()], vec!["--acp".to_string()], Vec::new()]
        }
    } else {
        vec![request
            .args
            .into_iter()
            .map(|a| a.trim().to_string())
            .filter(|a| !a.is_empty())
            .collect()]
    };

    let mut last_diagnostic = None;
    let mut chosen_args = candidate_arg_sets.first().cloned().unwrap_or_default();
    let mut acp_summary: Option<AcpProbeSessionSummary> = None;

    for args in candidate_arg_sets {
        match run_single_acp_probe(&resolved_path, &args, &env_map).await {
            Ok(summary) => {
                chosen_args = args;
                acp_summary = Some(summary);
                break;
            }
            Err(err) => {
                last_diagnostic = Some(format!(
                    "`{} {}`: {err}",
                    resolved_path.display(),
                    args.join(" ")
                ));
            }
        }
    }

    let agent_id_suggestion = suggest_agent_id(&resolved_path, acp_summary.as_ref());
    let file_stem = resolved_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("custom-cli")
        .to_string();

    if let Some(summary) = acp_summary {
        let final_version = version.or(summary.version);
        let display_name = summary.display_name.or(Some(file_stem));
        Ok(LocalAcpCliProbeView {
            resolved_path: resolved_path.display().to_string(),
            version: final_version,
            agent_id_suggestion,
            display_name,
            protocol_version: summary.protocol_version,
            acp_supported: true,
            authentication_required: summary.authentication_required,
            terminal_login_available: is_qoder,
            acp_args: chosen_args,
            modes: summary.modes,
            models: summary.models,
            diagnostic: None,
        })
    } else {
        Ok(LocalAcpCliProbeView {
            resolved_path: resolved_path.display().to_string(),
            version,
            agent_id_suggestion,
            display_name: Some(file_stem),
            protocol_version: None,
            acp_supported: false,
            authentication_required: false,
            terminal_login_available: false,
            acp_args: chosen_args,
            modes: Vec::new(),
            models: Vec::new(),
            diagnostic: last_diagnostic,
        })
    }
}

pub async fn resolve_local_cli_executable(raw_command: &str) -> Result<PathBuf, String> {
    let trimmed = raw_command.trim();
    if trimmed.is_empty() {
        return Err("CLI command or path must not be empty".to_string());
    }
    let expanded = if let Some(rest) = trimmed.strip_prefix("~/")
        && let Some(home) = dirs::home_dir()
    {
        home.join(rest)
    } else {
        PathBuf::from(trimmed)
    };

    let candidate = if expanded.is_absolute() || expanded.components().count() > 1 {
        if expanded.is_file() {
            Some(expanded)
        } else {
            None
        }
    } else {
        let _ = workspace_utils::shell::refresh_process_path().await;
        workspace_utils::shell::resolve_executable_path(trimmed).await
    }
    .ok_or_else(|| format!("Executable `{trimmed}` was not found on disk or PATH"))?;

    let canonical = tokio::fs::canonicalize(&candidate)
        .await
        .unwrap_or(candidate);
    Ok(workspace_utils::process::prefer_direct_spawn_executable(
        canonical,
    ))
}

async fn probe_cli_version(executable: &Path) -> Option<String> {
    let mut cmd = new_hidden_tokio_command(executable, ["--version"]);
    let output = run_command_output_with_timeout(&mut cmd, VERSION_TIMEOUT)
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = workspace_utils::process::decode_process_output(&output.stdout);
    let stderr = workspace_utils::process::decode_process_output(&output.stderr);
    let raw = [stdout.trim(), stderr.trim()]
        .into_iter()
        .find(|s| !s.is_empty())?;
    extract_semver_token(raw)
}

async fn run_single_acp_probe(
    executable: &Path,
    args: &[String],
    env_map: &BTreeMap<String, String>,
) -> Result<AcpProbeSessionSummary, String> {
    let mut cmd = new_hidden_tokio_command(executable, args);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (k, v) in env_map {
        cmd.env(k, v);
    }
    let (mut child, job) = group_spawn_no_window_with_job(&mut cmd)
        .map_err(|err| format!("failed to start process: {err}"))?;
    let mut stdin = child
        .inner()
        .stdin
        .take()
        .ok_or_else(|| "child missing stdin".to_string())?;
    let stdout = child
        .inner()
        .stdout
        .take()
        .ok_or_else(|| "child missing stdout".to_string())?;
    let mut reader = BufReader::new(stdout).lines();

    let probe_work = async {
        let init_req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": {
                    "name": "Dimo",
                    "version": env!("CARGO_PKG_VERSION"),
                }
            }
        });
        write_jsonrpc_line(&mut stdin, &init_req).await?;
        let init_resp =
            tokio::time::timeout(ACP_HANDSHAKE_TIMEOUT, read_response_for_id(&mut reader, 1))
                .await
                .map_err(|_| "ACP initialize timed out".to_string())??;

        let mut summary = parse_initialize_result(&parse_rpc_result(&init_resp)?);

        let working_dir = std::env::temp_dir();
        let new_session_req = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "session/new",
            "params": {
                "cwd": working_dir.display().to_string(),
                "mcpServers": []
            }
        });
        if write_jsonrpc_line(&mut stdin, &new_session_req)
            .await
            .is_ok()
            && let Ok(Ok(session_resp)) =
                tokio::time::timeout(ACP_SESSION_TIMEOUT, read_response_for_id(&mut reader, 2))
                    .await
        {
            match parse_rpc_result(&session_resp) {
                Ok(result) => populate_session_choices(&result, &mut summary),
                Err(_) => {
                    summary.authentication_required =
                        session_resp.pointer("/error/code").and_then(Value::as_i64) == Some(-32000);
                }
            }
        }

        Ok::<AcpProbeSessionSummary, String>(summary)
    };

    let result = probe_work.await;
    drop(stdin);
    let _ = job.terminate();
    let _ = kill_process_group(&mut child).await;
    result
}

async fn write_jsonrpc_line(
    stdin: &mut tokio::process::ChildStdin,
    payload: &Value,
) -> Result<(), String> {
    let mut line = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|err| format!("failed to write ACP request: {err}"))?;
    stdin
        .flush()
        .await
        .map_err(|err| format!("failed to flush ACP stdin: {err}"))
}

async fn read_response_for_id(
    reader: &mut tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    expected_id: u64,
) -> Result<Value, String> {
    while let Some(line) = reader
        .next_line()
        .await
        .map_err(|err| format!("failed reading ACP stdout: {err}"))?
    {
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if value.get("id").and_then(Value::as_u64) != Some(expected_id) {
            continue;
        }
        return Ok(value);
    }
    Err("ACP process closed stdout before answering handshake".to_string())
}

fn parse_rpc_result(response: &Value) -> Result<Value, String> {
    if let Some(error) = response.get("error") {
        return Err(error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("ACP error response")
            .to_string());
    }
    response
        .get("result")
        .cloned()
        .ok_or_else(|| "ACP response missing result".to_string())
}

pub fn qoder_cli_command(path: &Path) -> bool {
    path.file_stem()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            name.eq_ignore_ascii_case("qoder") || name.eq_ignore_ascii_case("qodercli")
        })
}

fn parse_initialize_result(result: &Value) -> AcpProbeSessionSummary {
    let protocol_version = result.get("protocolVersion").and_then(|v| {
        v.as_str()
            .map(ToString::to_string)
            .or_else(|| v.as_u64().map(|n| n.to_string()))
    });
    let agent_info = result.get("agentInfo");
    let display_name = agent_info
        .and_then(|info| info.get("title").or_else(|| info.get("name")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let version = agent_info
        .and_then(|info| info.get("version"))
        .and_then(Value::as_str)
        .and_then(extract_semver_token);
    AcpProbeSessionSummary {
        protocol_version,
        display_name,
        version,
        modes: Vec::new(),
        models: Vec::new(),
        authentication_required: false,
    }
}

fn populate_session_choices(result: &Value, summary: &mut AcpProbeSessionSummary) {
    if let Some(options) = result.get("configOptions").and_then(Value::as_array) {
        for option in options {
            let category = option
                .get("category")
                .or_else(|| option.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let labels = extract_option_labels(option);
            if category == "mode" {
                extend_unique(&mut summary.modes, labels);
            } else if category == "model" {
                extend_unique(&mut summary.models, labels);
            }
        }
    }
    if let Some(available) = result
        .get("modes")
        .and_then(|m| m.get("availableModes"))
        .and_then(Value::as_array)
    {
        let labels = available.iter().filter_map(|item| {
            item.get("name")
                .or_else(|| item.get("id"))
                .and_then(Value::as_str)
                .map(ToString::to_string)
        });
        extend_unique(&mut summary.modes, labels);
    }
    if let Some(available) = result
        .get("models")
        .and_then(|m| m.get("availableModels"))
        .and_then(Value::as_array)
    {
        let labels = available.iter().filter_map(|item| {
            item.get("name")
                .or_else(|| item.get("modelId"))
                .and_then(Value::as_str)
                .map(ToString::to_string)
        });
        extend_unique(&mut summary.models, labels);
    }
}

fn extract_option_labels(option: &Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(choices) = option.get("options").and_then(Value::as_array) {
        for item in choices {
            if let Some(sub) = item.get("options").and_then(Value::as_array) {
                for nested in sub {
                    if let Some(label) = nested
                        .get("name")
                        .or_else(|| nested.get("value"))
                        .and_then(Value::as_str)
                    {
                        out.push(label.to_string());
                    }
                }
            } else if let Some(label) = item
                .get("name")
                .or_else(|| item.get("value"))
                .and_then(Value::as_str)
            {
                out.push(label.to_string());
            }
        }
    }
    out
}

fn extend_unique(target: &mut Vec<String>, items: impl IntoIterator<Item = String>) {
    for item in items {
        let trimmed = item.trim();
        if !trimmed.is_empty() && !target.iter().any(|existing| existing == trimmed) {
            target.push(trimmed.to_string());
        }
    }
}

pub fn extract_semver_token(raw: &str) -> Option<String> {
    let re = regex::Regex::new(r"([0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?)").ok()?;
    re.captures(raw)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str().to_string())
}

fn suggest_agent_id(resolved_path: &Path, summary: Option<&AcpProbeSessionSummary>) -> String {
    let base = summary
        .and_then(|s| s.display_name.as_deref())
        .or_else(|| resolved_path.file_stem().and_then(|s| s.to_str()))
        .unwrap_or("custom-cli");
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in base.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !slug.is_empty() {
            slug.push('_');
            last_dash = true;
        }
    }
    let slug = slug.trim_matches('_');
    if slug.is_empty() {
        "custom_cli".to_string()
    } else if slug.starts_with(|c: char| c.is_ascii_digit()) {
        format!("cli_{slug}")
    } else {
        slug.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_initialize_and_session_config_options() {
        let init = json!({
            "protocolVersion": 1,
            "agentInfo": { "name": "devin", "title": "Devin CLI", "version": "3000.15.14" }
        });
        let mut summary = parse_initialize_result(&init);
        assert_eq!(summary.protocol_version.as_deref(), Some("1"));
        assert_eq!(summary.display_name.as_deref(), Some("Devin CLI"));
        assert_eq!(summary.version.as_deref(), Some("3000.15.14"));

        let session = json!({
            "sessionId": "abc",
            "configOptions": [
                {
                    "id": "mode",
                    "category": "mode",
                    "options": [{"value": "ask", "name": "Ask"}, {"value": "yolo", "name": "YOLO"}]
                },
                {
                    "id": "model",
                    "category": "model",
                    "options": [{"value": "claude-opus-4-6", "name": "Claude Opus 4.6"}]
                }
            ]
        });
        populate_session_choices(&session, &mut summary);
        assert_eq!(summary.modes, vec!["Ask", "YOLO"]);
        assert_eq!(summary.models, vec!["Claude Opus 4.6"]);
    }

    #[test]
    fn suggests_valid_snake_case_agent_id() {
        let id = suggest_agent_id(Path::new("/usr/bin/my-agent"), None);
        assert_eq!(id, "my_agent");
    }
}
