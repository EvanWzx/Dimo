use std::{
    collections::HashSet,
    path::Path,
    sync::Arc,
};

use agents::{
    AgentId, BuiltInProfileCatalog, RegistryAgentEntry, RegistryDistributions,
    bundled_community_acp_presets, current_platform, parse_registry_distributions_json,
    suppressed_registry_ids_for_built_ins,
};
use api_types::AgentDiscoveryProgressView;
use db::models::agent_management::{RegistrySnapshotRepository, UserAgentDefinitionRepository};
use futures::StreamExt;
use sqlx::SqlitePool;

use super::{
    agent_management_runtime::{AgentManagementRuntimeState, LocalRuntimeEvidence},
    agent_registry::AgentRegistrySnapshotStore,
    local_runtime_discovery::{emit_discovery_progress, probe_candidate},
};

const MAX_CONCURRENT_REGISTRY_CLI_PROBES: usize = 8;

const GENERIC_RUNTIME_COMMANDS: &[&str] = &[
    "node",
    "npm",
    "npx",
    "uv",
    "uvx",
    "python",
    "python3",
    "sh",
    "bash",
    "zsh",
    "cmd",
    "powershell",
    "pwsh",
    "bun",
    "deno",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegistryCliDiscoveryTarget {
    pub agent_id: AgentId,
    pub executables: Vec<String>,
}

pub async fn collect_registry_cli_targets(pool: &SqlitePool) -> Vec<RegistryCliDiscoveryTarget> {
    let built_in_catalog = BuiltInProfileCatalog::bundled();
    let suppressed_registry_ids = suppressed_registry_ids_for_built_ins();
    let platform = current_platform();
    let mut seen_agents = HashSet::new();
    let mut targets = Vec::new();

    if let Ok(Some(snapshot)) =
        AgentRegistrySnapshotStore::new(RegistrySnapshotRepository::new(pool.clone()))
            .load()
            .await
    {
        for entry in snapshot.entries {
            if !include_registry_entry(&built_in_catalog, suppressed_registry_ids, &entry) {
                continue;
            }
            let executables = extract_registry_executables(&entry, &platform);
            if !executables.is_empty() && seen_agents.insert(entry.agent_id.clone()) {
                targets.push(RegistryCliDiscoveryTarget {
                    agent_id: entry.agent_id,
                    executables,
                });
            }
        }
    }

    if let Ok(user_definitions) = UserAgentDefinitionRepository::new(pool.clone()).list().await {
        for definition in user_definitions {
            if seen_agents.contains(&definition.agent_id) {
                continue;
            }
            if definition.distribution_kind == api_types::UserAgentDistributionKind::LocalCli
                && let Ok((
                    agents::user_agent_extensions::ParsedCustomUserDistribution::LocalCli(local),
                    _,
                )) = agents::user_agent_extensions::parse_and_normalize_custom_distribution(
                    definition.distribution_kind,
                    &definition.distributions_json,
                )
                && seen_agents.insert(definition.agent_id.clone())
            {
                targets.push(RegistryCliDiscoveryTarget {
                    agent_id: definition.agent_id,
                    executables: vec![local.command],
                });
                continue;
            }
            if let Ok(distributions) = parse_registry_distributions_json(&definition.distributions_json)
            {
                let mut executables = Vec::new();
                collect_executables_from_distributions(
                    &distributions,
                    &platform,
                    None,
                    None,
                    &mut executables,
                );
                if !executables.is_empty() && seen_agents.insert(definition.agent_id.clone()) {
                    targets.push(RegistryCliDiscoveryTarget {
                        agent_id: definition.agent_id,
                        executables,
                    });
                }
            }
        }
    }

    for preset in bundled_community_acp_presets() {
        let Ok(agent_id) = AgentId::parse(preset.agent_id) else {
            continue;
        };
        if built_in_catalog.profile(&agent_id).is_some() || seen_agents.contains(&agent_id) {
            continue;
        }
        if let Ok(distributions) = parse_registry_distributions_json(preset.distribution_json) {
            let mut executables = Vec::new();
            collect_executables_from_distributions(
                &distributions,
                &platform,
                Some(preset.agent_id),
                Some(preset.preset_id),
                &mut executables,
            );
            if !executables.is_empty() && seen_agents.insert(agent_id.clone()) {
                targets.push(RegistryCliDiscoveryTarget {
                    agent_id,
                    executables,
                });
            }
        }
    }

    targets
}

pub async fn discover_registry_cli_targets(
    targets: Vec<RegistryCliDiscoveryTarget>,
    runtime: Arc<AgentManagementRuntimeState>,
    on_progress: Arc<dyn Fn(AgentDiscoveryProgressView) + Send + Sync>,
) {
    let jobs = targets.into_iter().map(|target| {
        let runtime = Arc::clone(&runtime);
        let on_progress = Arc::clone(&on_progress);
        async move {
            let evidence = probe_target_executables(&target.executables).await;
            let found = evidence.is_some();
            runtime
                .replace_local_runtime(target.agent_id.clone(), evidence.clone())
                .await;
            runtime
                .replace_acp_adapter(target.agent_id.clone(), evidence)
                .await;
            runtime
                .record_local_runtime_discovery(target.agent_id, found)
                .await;
            emit_discovery_progress(&runtime, &on_progress).await;
        }
    });
    futures::stream::iter(jobs)
        .buffer_unordered(MAX_CONCURRENT_REGISTRY_CLI_PROBES)
        .collect::<Vec<_>>()
        .await;
}

async fn probe_target_executables(executables: &[String]) -> Option<LocalRuntimeEvidence> {
    for executable in executables {
        if let Ok(evidence) = probe_candidate(executable, &["--version"]).await {
            return Some(evidence);
        }
    }
    None
}

fn include_registry_entry(
    built_in_catalog: &BuiltInProfileCatalog,
    suppressed_registry_ids: &[&str],
    entry: &RegistryAgentEntry,
) -> bool {
    built_in_catalog.profile(&entry.agent_id).is_none()
        && !suppressed_registry_ids.contains(&entry.registry_id.as_str())
        && !suppressed_registry_ids.contains(&entry.agent_id.as_str())
}

fn extract_registry_executables(entry: &RegistryAgentEntry, platform: &str) -> Vec<String> {
    let mut out = Vec::new();
    collect_executables_from_distributions(
        &entry.distributions,
        platform,
        Some(entry.agent_id.as_str()),
        Some(entry.registry_id.as_str()),
        &mut out,
    );
    out
}

pub(crate) fn collect_executables_from_distributions(
    distributions: &RegistryDistributions,
    platform: &str,
    agent_id_hint: Option<&str>,
    registry_id_hint: Option<&str>,
    out: &mut Vec<String>,
) {
    if let Some(binary_map) = &distributions.binary
        && let Some(target) = binary_map.get(platform)
        && let Some(cmd) = normalize_candidate_command(&target.cmd)
    {
        push_unique(out, cmd);
    }
    if let Some(id) = registry_id_hint
        && let Some(cmd) = normalize_id_as_cli_name(id)
    {
        push_unique(out, cmd);
    }
    if let Some(id) = agent_id_hint
        && let Some(cmd) = normalize_id_as_cli_name(id)
    {
        push_unique(out, cmd);
    }
}

fn normalize_candidate_command(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = Path::new(trimmed);
    let candidate = if path.is_absolute() {
        trimmed.to_string()
    } else {
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(trimmed)
            .to_string()
    };
    let stem = candidate
        .strip_suffix(".exe")
        .or_else(|| candidate.strip_suffix(".cmd"))
        .unwrap_or(&candidate)
        .to_ascii_lowercase();
    if stem.is_empty() || GENERIC_RUNTIME_COMMANDS.contains(&stem.as_str()) {
        return None;
    }
    Some(candidate)
}

fn normalize_id_as_cli_name(id: &str) -> Option<String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let base = trimmed.rsplit('/').next().unwrap_or(trimmed);
    let cli_name = base
        .strip_suffix("-acp")
        .or_else(|| base.strip_suffix("_acp"))
        .unwrap_or(base)
        .replace('_', "-");
    if cli_name.is_empty() || GENERIC_RUNTIME_COMMANDS.contains(&cli_name.to_ascii_lowercase().as_str()) {
        return None;
    }
    Some(cli_name)
}

fn push_unique(items: &mut Vec<String>, candidate: String) {
    if !items.iter().any(|existing| existing == &candidate) {
        items.push(candidate);
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use agents::RegistryBinaryTarget;

    #[test]
    fn extracts_non_generic_binary_and_registry_cli_names() {
        let mut binary = BTreeMap::new();
        binary.insert(
            "linux-x86_64".to_string(),
            RegistryBinaryTarget {
                archive: "https://example.com/devin.tar.gz".to_string(),
                sha256: None,
                cmd: "./devin".to_string(),
                args: vec!["acp".to_string()],
                env: BTreeMap::new(),
            },
        );
        let distributions = RegistryDistributions {
            binary: Some(binary),
            npx: None,
            uvx: None,
        };
        let mut out = Vec::new();
        collect_executables_from_distributions(
            &distributions,
            "linux-x86_64",
            Some("devin"),
            Some("devin"),
            &mut out,
        );
        assert_eq!(out, vec!["devin"]);
    }

    #[test]
    fn strips_acp_suffix_for_fallback_cli_candidate() {
        assert_eq!(
            normalize_id_as_cli_name("deepseek-acp").as_deref(),
            Some("deepseek")
        );
        assert_eq!(
            normalize_id_as_cli_name("mimo_code").as_deref(),
            Some("mimo-code")
        );
        assert_eq!(normalize_id_as_cli_name("npx"), None);
    }
}
