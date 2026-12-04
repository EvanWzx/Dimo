use agents::AgentId;
use api_types::{AgentOperationKind, AgentOperationReceipt, AgentOperationStatus};
use application::ApplicationError;
use db::DbPool;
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
    events.emit("agent-management-snapshot-invalidated", json!({}));
    Ok(AgentOperationReceipt {
        operation_id: Uuid::new_v4().to_string(),
        agent_id: agent_id.clone(),
        kind,
        status: AgentOperationStatus::Succeeded,
    })
}
