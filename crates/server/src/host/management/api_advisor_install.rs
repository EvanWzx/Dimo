use agents::AgentId;
use agents::user_agent_extensions::{
    ParsedCustomUserDistribution, parse_and_normalize_custom_distribution,
};
use api_types::{
    AgentOperationKind, AgentOperationReceipt, AgentOperationStatus, ApiAdvisorProtocol,
    UserAgentDistributionKind,
};
use application::ApplicationError;
use db::{DbPool, models::agent_management::UserAgentDefinitionRepository};
use serde_json::json;
use uuid::Uuid;

use crate::{host::events::HostEventBus, plan_host_agent_install};

/// Installs or updates a virtual `ApiAdvisor` agent immediately without
/// queuing a local binary download/install job.
pub(in crate::host) async fn install_immediately(
    pool: &DbPool,
    events: &HostEventBus,
    agent_id: &AgentId,
    kind: AgentOperationKind,
) -> Result<AgentOperationReceipt, ApplicationError> {
    let plan = plan_host_agent_install(pool, agent_id.as_str())
        .await
        .map_err(|error| ApplicationError::bad_request(error.to_string()))?;
    let data_dir = utils::assets::host_data_dir();
    crate::agent_install::install_resolved_plan_with_progress(pool, &data_dir, &plan, |_, _| {})
        .await
        .map_err(|error| ApplicationError::bad_request(error.to_string()))?;
    let _ = super::persist_observed_authentication(pool, agent_id).await;
    let _ = conversations::invalidate_open_capability_catalog(pool, agent_id).await;
    if let Err(error) = publish_configured_models(pool, agent_id).await {
        tracing::warn!(%agent_id, %error, "could not publish API advisor controls");
    }
    events.emit("agent-management-snapshot-invalidated", json!({}));
    Ok(AgentOperationReceipt {
        operation_id: Uuid::new_v4().to_string(),
        agent_id: agent_id.clone(),
        kind,
        status: AgentOperationStatus::Succeeded,
    })
}

async fn publish_configured_models(
    pool: &DbPool,
    agent_id: &AgentId,
) -> Result<(), conversations::ConversationServiceError> {
    let launch = conversations::resolve_agent_runtime_launch_settings(pool, agent_id).await?;
    if let Some(controls) = agents::bundled_controls_snapshot(agent_id.as_str(), &launch.env, false)
    {
        conversations::record_open_capability_catalog(pool, agent_id, &launch, &controls).await?;
    }
    Ok(())
}

pub(in crate::host) async fn saved_connection_key(
    pool: &DbPool,
    agent_id: &AgentId,
    protocol: ApiAdvisorProtocol,
    base_url: &str,
) -> Result<Option<String>, ApplicationError> {
    let Some(record) = UserAgentDefinitionRepository::new(pool.clone())
        .find(agent_id)
        .await
        .map_err(crate::domains::internal_error)?
    else {
        return Ok(None);
    };
    if record.distribution_kind != UserAgentDistributionKind::ApiAdvisor {
        return Ok(None);
    }
    let (ParsedCustomUserDistribution::ApiAdvisor(saved), _) =
        parse_and_normalize_custom_distribution(
            record.distribution_kind,
            &record.distributions_json,
        )
        .map_err(ApplicationError::bad_request)?
    else {
        return Ok(None);
    };
    Ok(
        (protocol == saved.protocol && base_url.trim().trim_end_matches('/') == saved.base_url)
            .then_some(saved.api_key),
    )
}
