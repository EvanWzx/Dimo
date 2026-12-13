use std::{collections::HashMap, path::Path};

use agents::{
    BuiltInProfileCatalog,
    acp_cli_probe::{qoder_cli_command, resolve_local_cli_executable},
    user_agent_extensions::{
        ParsedCustomUserDistribution, parse_and_normalize_custom_distribution,
    },
};
use api_types::{
    AgentId, AgentManagementActionReceipt, AgentManagementActionView, LocalAcpCliProbeRequest,
    UserAgentDistributionKind,
};
use application::ApplicationError;
use db::{DbPool, models::agent_management::UserAgentDefinitionRepository};

use super::{ResolvedManagementProgram, execute_non_antigravity_action, management_action_view};
use crate::domains::internal_error;

pub(super) struct QoderLocalCli {
    command: String,
    environment: HashMap<String, String>,
}

fn qoder_id() -> AgentId {
    AgentId::parse("qoder").expect("bundled Qoder ID")
}

fn login_action() -> &'static agents::ProfileManagementAction {
    let actions = BuiltInProfileCatalog::management()
        .profile(&qoder_id())
        .expect("bundled Qoder profile")
        .management_actions;
    actions
        .iter()
        .find(|action| action.id == "login")
        .expect("bundled Qoder login action")
}

impl QoderLocalCli {
    fn from_config(
        command: String,
        args: &[String],
        mut environment: HashMap<String, String>,
    ) -> Self {
        if let Some(dir) = args
            .iter()
            .take_while(|arg| arg.as_str() != "--")
            .enumerate()
            .find_map(|(index, arg)| {
                if arg == "--config-dir" {
                    args.get(index + 1).map(String::as_str)
                } else {
                    arg.strip_prefix("--config-dir=")
                }
            })
        {
            environment.insert("QODER_CONFIG_DIR".to_string(), dir.to_string());
        }
        Self {
            command,
            environment,
        }
    }

    pub(super) async fn installed(
        pool: &DbPool,
        agent_id: &AgentId,
    ) -> Result<Option<Self>, ApplicationError> {
        let Some(record) = UserAgentDefinitionRepository::new(pool.clone())
            .find(agent_id)
            .await
            .map_err(internal_error)?
        else {
            return Ok(None);
        };
        if record.distribution_kind != UserAgentDistributionKind::LocalCli {
            return Ok(None);
        }
        let (ParsedCustomUserDistribution::LocalCli(local), _) =
            parse_and_normalize_custom_distribution(
                record.distribution_kind,
                &record.distributions_json,
            )
            .map_err(ApplicationError::bad_request)?
        else {
            return Ok(None);
        };
        if !qoder_cli_command(Path::new(&local.command)) {
            return Ok(None);
        }
        Ok(Some(Self::from_config(
            local.command,
            &local.args,
            local.env.into_iter().collect(),
        )))
    }

    pub(super) async fn signed_in(&self) -> bool {
        if self
            .environment
            .get("QODER_PERSONAL_ACCESS_TOKEN")
            .is_some_and(|value| !value.trim().is_empty())
        {
            return true;
        }
        let Some(home) = dirs::home_dir() else {
            return false;
        };
        agents::official_account_present(&home, &qoder_id(), &self.environment).await
    }

    async fn resolve_program(&self) -> Option<ResolvedManagementProgram> {
        let path = resolve_local_cli_executable(&self.command).await.ok()?;
        qoder_cli_command(&path).then(|| {
            let mut args = Vec::new();
            if let Some(dir) = self
                .environment
                .get("QODER_CONFIG_DIR")
                .filter(|dir| !dir.trim().is_empty())
            {
                // The current CLI takes --config-dir as a command-line option.
                args.extend(["--config-dir".to_owned(), dir.clone()]);
            }
            args.extend(
                login_action().programs[0]
                    .args
                    .iter()
                    .map(|arg| (*arg).to_string()),
            );
            ResolvedManagementProgram { path, args }
        })
    }

    pub(super) async fn action(&self) -> AgentManagementActionView {
        management_action_view(
            &qoder_id(),
            login_action(),
            self.resolve_program().await.is_some(),
        )
    }

    pub(super) async fn launch(
        &self,
        agent_id: AgentId,
    ) -> Result<AgentManagementActionReceipt, ApplicationError> {
        let action = login_action();
        let program = self.resolve_program().await;
        execute_non_antigravity_action(&agent_id, action, &self.environment, program).await?;
        Ok(AgentManagementActionReceipt {
            agent_id,
            action_id: action.id.to_owned(),
            launched: true,
        })
    }

    pub(super) async fn launch_draft(
        agent_id: AgentId,
        draft: LocalAcpCliProbeRequest,
    ) -> Result<AgentManagementActionReceipt, ApplicationError> {
        let local = Self::from_config(
            draft.command,
            &draft.args,
            draft
                .environment
                .into_iter()
                .map(|entry| (entry.name, entry.value))
                .collect(),
        );
        local.launch(agent_id).await
    }
}
