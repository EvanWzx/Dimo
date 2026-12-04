//! Decoupled distribution schemas, validation, view mapping, and install planning
//! for user-declared `local_cli` (generic ACP/local CLI) and `api_advisor`
//! (read-only HTTP Ask advisor) Agents.

use std::collections::BTreeMap;

use api_types::{
    AgentId, ApiAdvisorProtocol, UserAgentDistributionKind, UserAgentDistributionView,
    UserAgentEnvironmentVariableView, UserAgentIntegrityKind,
};
use serde::{Deserialize, Serialize};

use crate::install_planner::{
    ArtifactTrust, LockedInstallSource, PlannedDistributionKind, PlannedInstallComponent,
    ResolvedInstallPlan,
};

pub const API_ADVISOR_ENGINE_ID: &str = "api-advisor";
pub const API_ADVISOR_VIRTUAL_PROGRAM: &str = "/__dimo_virtual__/api_advisor";
pub const API_ADVISOR_DEFAULT_CONTEXT_TOKENS: u32 = 128_000;

pub const ENV_API_ADVISOR_ACTIVE: &str = "DIMO_API_ADVISOR";
pub const ENV_API_ADVISOR_PROTOCOL: &str = "DIMO_API_ADVISOR_PROTOCOL";
pub const ENV_API_ADVISOR_BASE_URL: &str = "DIMO_API_ADVISOR_BASE_URL";
pub const ENV_API_ADVISOR_API_KEY: &str = "DIMO_API_ADVISOR_API_KEY";
pub const ENV_API_ADVISOR_MODEL: &str = "DIMO_API_ADVISOR_MODEL";
pub const ENV_API_ADVISOR_MODELS: &str = "DIMO_API_ADVISOR_MODELS";
pub const ENV_API_ADVISOR_SYSTEM_PROMPT: &str = "DIMO_API_ADVISOR_SYSTEM_PROMPT";
pub const ENV_API_ADVISOR_MAX_CONTEXT_TOKENS: &str = "DIMO_API_ADVISOR_MAX_CONTEXT_TOKENS";
pub const ENV_API_ADVISOR_CONVERSATION_ID: &str = "DIMO_API_ADVISOR_CONVERSATION_ID";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalCliDistribution {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiAdvisorDistribution {
    pub protocol: ApiAdvisorProtocol,
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    pub default_model: String,
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default)]
    pub system_prompt: Option<String>,
    #[serde(default)]
    pub max_context_tokens: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomUserDistributionDocument {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_cli: Option<LocalCliDistribution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_advisor: Option<ApiAdvisorDistribution>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedCustomUserDistribution {
    LocalCli(LocalCliDistribution),
    ApiAdvisor(ApiAdvisorDistribution),
}

pub fn is_custom_extension_kind(kind: UserAgentDistributionKind) -> bool {
    matches!(
        kind,
        UserAgentDistributionKind::LocalCli | UserAgentDistributionKind::ApiAdvisor
    )
}

pub fn is_virtual_api_advisor_program(path: &std::path::Path) -> bool {
    path == std::path::Path::new(API_ADVISOR_VIRTUAL_PROGRAM)
}

pub fn parse_and_normalize_custom_distribution(
    kind: UserAgentDistributionKind,
    raw_json: &str,
) -> Result<(ParsedCustomUserDistribution, String), String> {
    let mut doc: CustomUserDistributionDocument = serde_json::from_str(raw_json)
        .map_err(|error| format!("Custom Agent distribution schema validation failed: {error}"))?;
    match kind {
        UserAgentDistributionKind::LocalCli => {
            let mut local = doc
                .local_cli
                .take()
                .ok_or_else(|| "Agent definition does not contain `local_cli` configuration".to_string())?;
            local.command = local.command.trim().to_string();
            if local.command.is_empty() {
                return Err("Local CLI command or path must not be empty".to_string());
            }
            local.args = local
                .args
                .into_iter()
                .map(|arg| arg.trim().to_string())
                .filter(|arg| !arg.is_empty())
                .collect();
            let normalized = serde_json::to_string(&CustomUserDistributionDocument {
                local_cli: Some(local.clone()),
                api_advisor: None,
            })
            .map_err(|error| format!("Custom Agent distribution serialization failed: {error}"))?;
            Ok((ParsedCustomUserDistribution::LocalCli(local), normalized))
        }
        UserAgentDistributionKind::ApiAdvisor => {
            let mut advisor = doc.api_advisor.take().ok_or_else(|| {
                "Agent definition does not contain `api_advisor` configuration".to_string()
            })?;
            advisor.base_url = advisor.base_url.trim().trim_end_matches('/').to_string();
            if !advisor.base_url.starts_with("http://") && !advisor.base_url.starts_with("https://")
            {
                return Err("API Advisor base_url must start with http:// or https://".to_string());
            }
            advisor.default_model = advisor.default_model.trim().to_string();
            if advisor.default_model.is_empty() {
                return Err("API Advisor default_model must not be empty".to_string());
            }
            advisor.api_key = advisor.api_key.trim().to_string();
            let mut deduped = Vec::new();
            for model in std::iter::once(advisor.default_model.clone())
                .chain(advisor.models.into_iter())
                .map(|m| m.trim().to_string())
                .filter(|m| !m.is_empty())
            {
                if !deduped.iter().any(|existing| existing == &model) {
                    deduped.push(model);
                }
            }
            advisor.models = deduped;
            advisor.system_prompt = advisor
                .system_prompt
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let normalized = serde_json::to_string(&CustomUserDistributionDocument {
                local_cli: None,
                api_advisor: Some(advisor.clone()),
            })
            .map_err(|error| format!("Custom Agent distribution serialization failed: {error}"))?;
            Ok((ParsedCustomUserDistribution::ApiAdvisor(advisor), normalized))
        }
        other => Err(format!("Unsupported custom extension distribution kind: {other:?}")),
    }
}

pub fn custom_distribution_view(
    kind: UserAgentDistributionKind,
    platform: &str,
    raw_json: &str,
) -> Result<UserAgentDistributionView, String> {
    let (parsed, _) = parse_and_normalize_custom_distribution(kind, raw_json)?;
    match parsed {
        ParsedCustomUserDistribution::LocalCli(local) => Ok(UserAgentDistributionView {
            kind,
            platform: platform.to_string(),
            platform_supported: true,
            package: None,
            archive_url: None,
            command: local.command,
            args: local.args,
            environment: local
                .env
                .into_iter()
                .map(|(name, value)| UserAgentEnvironmentVariableView { name, value })
                .collect(),
            sha256: None,
            integrity: UserAgentIntegrityKind::TrustOnFirstUse,
            api_protocol: None,
            api_base_url: None,
            api_default_model: None,
            api_models: None,
            api_system_prompt: None,
            api_max_context_tokens: None,
        }),
        ParsedCustomUserDistribution::ApiAdvisor(advisor) => Ok(UserAgentDistributionView {
            kind,
            platform: platform.to_string(),
            platform_supported: true,
            package: None,
            archive_url: Some(advisor.base_url.clone()),
            command: API_ADVISOR_VIRTUAL_PROGRAM.to_string(),
            args: Vec::new(),
            environment: Vec::new(),
            sha256: None,
            integrity: UserAgentIntegrityKind::EcosystemLock,
            api_protocol: Some(advisor.protocol),
            api_base_url: Some(advisor.base_url),
            api_default_model: Some(advisor.default_model),
            api_models: Some(advisor.models),
            api_system_prompt: advisor.system_prompt,
            api_max_context_tokens: advisor.max_context_tokens,
        }),
    }
}

pub fn inject_api_advisor_env(
    advisor: &ApiAdvisorDistribution,
    env: &mut BTreeMap<String, String>,
) {
    env.insert(ENV_API_ADVISOR_ACTIVE.to_string(), "1".to_string());
    let protocol_str = match advisor.protocol {
        ApiAdvisorProtocol::OpenAiChat => "open_ai_chat",
        ApiAdvisorProtocol::AnthropicMessages => "anthropic_messages",
    };
    env.insert(
        ENV_API_ADVISOR_PROTOCOL.to_string(),
        protocol_str.to_string(),
    );
    env.insert(ENV_API_ADVISOR_BASE_URL.to_string(), advisor.base_url.clone());
    if !advisor.api_key.is_empty() {
        env.insert(ENV_API_ADVISOR_API_KEY.to_string(), advisor.api_key.clone());
    }
    env.insert(
        ENV_API_ADVISOR_MODEL.to_string(),
        advisor.default_model.clone(),
    );
    if !advisor.models.is_empty() {
        env.insert(
            ENV_API_ADVISOR_MODELS.to_string(),
            advisor.models.join(","),
        );
    }
    if let Some(prompt) = advisor.system_prompt.as_deref()
        && !prompt.trim().is_empty()
    {
        env.insert(ENV_API_ADVISOR_SYSTEM_PROMPT.to_string(), prompt.to_string());
    }
    env.insert(
        ENV_API_ADVISOR_MAX_CONTEXT_TOKENS.to_string(),
        advisor
            .max_context_tokens
            .unwrap_or(API_ADVISOR_DEFAULT_CONTEXT_TOKENS)
            .to_string(),
    );
}

pub fn plan_custom_user_install(
    agent_id: AgentId,
    version: String,
    definition_sha256: String,
    kind: UserAgentDistributionKind,
    raw_json: &str,
    platform: String,
) -> Result<ResolvedInstallPlan, String> {
    let (parsed, _) = parse_and_normalize_custom_distribution(kind, raw_json)?;
    let component = match parsed {
        ParsedCustomUserDistribution::LocalCli(local) => PlannedInstallComponent {
            component_id: "combined_runtime".to_string(),
            distribution_kind: PlannedDistributionKind::LocalCli,
            version: version.clone(),
            resolved_source: local.command.clone(),
            command: local.command,
            args: local.args,
            env: local.env,
            trust: ArtifactTrust::Tofu,
        },
        ParsedCustomUserDistribution::ApiAdvisor(advisor) => {
            let mut env = BTreeMap::new();
            inject_api_advisor_env(&advisor, &mut env);
            PlannedInstallComponent {
                component_id: "combined_runtime".to_string(),
                distribution_kind: PlannedDistributionKind::ApiAdvisor,
                version: version.clone(),
                resolved_source: advisor.base_url.clone(),
                command: API_ADVISOR_VIRTUAL_PROGRAM.to_string(),
                args: Vec::new(),
                env,
                trust: ArtifactTrust::Tofu,
            }
        }
    };
    Ok(ResolvedInstallPlan {
        agent_id,
        source: LockedInstallSource::UserDefinition { definition_sha256 },
        version,
        platform,
        components: vec![component],
    })
}

/// Synthesizes a ready-to-launch [`crate::SessionLaunchLock`] directly from a
/// persisted `api_advisor` user definition so pure HTTP advisors remain
/// launchable even before an explicit install lock row has been materialized.
pub fn synthesize_api_advisor_launch_lock(
    agent_id: &AgentId,
    version: &str,
    raw_json: &str,
) -> Result<crate::SessionLaunchLock, String> {
    let (parsed, _) =
        parse_and_normalize_custom_distribution(UserAgentDistributionKind::ApiAdvisor, raw_json)?;
    let ParsedCustomUserDistribution::ApiAdvisor(advisor) = parsed else {
        return Err("User definition is not an api_advisor distribution".to_string());
    };
    let mut env = BTreeMap::new();
    inject_api_advisor_env(&advisor, &mut env);
    let normalized_version = if version.trim().is_empty() {
        "1.0.0".to_string()
    } else {
        version.trim().to_string()
    };
    Ok(crate::SessionLaunchLock {
        agent_id: agent_id.clone(),
        absolute_acp_program: std::path::PathBuf::from(API_ADVISOR_VIRTUAL_PROGRAM),
        args: Vec::new(),
        env,
        runtime_version: normalized_version.clone(),
        acp_version: normalized_version,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_local_cli_distribution() {
        let raw = r#"{"local_cli":{"command":"  /usr/local/bin/devin  ","args":["acp"," "],"env":{"FOO":"bar"}}}"#;
        let (parsed, normalized) =
            parse_and_normalize_custom_distribution(UserAgentDistributionKind::LocalCli, raw)
                .expect("valid local_cli");
        match parsed {
            ParsedCustomUserDistribution::LocalCli(local) => {
                assert_eq!(local.command, "/usr/local/bin/devin");
                assert_eq!(local.args, vec!["acp"]);
                assert_eq!(local.env.get("FOO").map(String::as_str), Some("bar"));
            }
            ParsedCustomUserDistribution::ApiAdvisor(_) => panic!("unexpected variant"),
        }
        assert!(normalized.contains("\"local_cli\""));
        assert!(!normalized.contains("api_advisor"));
    }

    #[test]
    fn normalizes_and_dedupes_api_advisor_models() {
        let raw = r#"{"api_advisor":{"protocol":"anthropic_messages","base_url":"https://api.anthropic.com/","api_key":"sk-ant-1","default_model":"claude-sonnet-4-5","models":["claude-opus-4-1","claude-sonnet-4-5"]}}"#;
        let (parsed, _) =
            parse_and_normalize_custom_distribution(UserAgentDistributionKind::ApiAdvisor, raw)
                .expect("valid api_advisor");
        match parsed {
            ParsedCustomUserDistribution::ApiAdvisor(advisor) => {
                assert_eq!(advisor.base_url, "https://api.anthropic.com");
                assert_eq!(
                    advisor.models,
                    vec!["claude-sonnet-4-5", "claude-opus-4-1"]
                );
            }
            ParsedCustomUserDistribution::LocalCli(_) => panic!("unexpected variant"),
        }
    }

    #[test]
    fn synthesized_api_advisor_lock_passes_session_gate() {
        let agent_id = AgentId::parse("gpt-astra").expect("valid agent id");
        let raw = r#"{"api_advisor":{"protocol":"open_ai_chat","base_url":"https://api.example.com/v1","api_key":"sk-test","default_model":"gpt-5","models":["gpt-5","gpt-5-mini"]}}"#;
        let lock = synthesize_api_advisor_launch_lock(&agent_id, "1.0.0", raw)
            .expect("synthesized lock");
        assert!(is_virtual_api_advisor_program(&lock.absolute_acp_program));
        assert_eq!(lock.env.get(ENV_API_ADVISOR_ACTIVE).map(String::as_str), Some("1"));
        assert_eq!(lock.env.get(ENV_API_ADVISOR_MODEL).map(String::as_str), Some("gpt-5"));

        let auth = crate::SessionGate
            .authorize(crate::SessionGateInput {
                snapshot: crate::AgentManagementSnapshot {
                    agent_id: agent_id.clone(),
                    enabled: true,
                    lifecycle: api_types::AgentLifecycleState::Ready,
                    authentication: api_types::AgentAuthenticationStatus::NotRequired,
                    required_components: Vec::new(),
                },
                current_lock: Some(lock),
                requested_defaults: BTreeMap::new(),
                advertised_option_ids: Vec::new(),
                existing_binding: None,
                explicit_rebind: false,
            })
            .expect("session gate authorization should succeed");
        assert_eq!(auth.agent_id, agent_id);
        assert!(is_virtual_api_advisor_program(&auth.absolute_acp_program));
    }
}
