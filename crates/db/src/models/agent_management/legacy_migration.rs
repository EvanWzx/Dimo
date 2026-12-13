use sqlx::SqlitePool;

use super::AgentManagementRepositoryError;

const EXPLICIT_MEMBERSHIP_MIGRATION: &str = "explicit-agent-membership-v1";

pub struct LegacyAgentMigration;

impl LegacyAgentMigration {
    pub async fn run(pool: &SqlitePool) -> Result<(), AgentManagementRepositoryError> {
        let mut tx = pool.begin().await?;
        let claimed = sqlx::query(
            "INSERT OR IGNORE INTO agent_management_migration_state (migration_key, completed_at) VALUES (?, CURRENT_TIMESTAMP)",
        )
        .bind(EXPLICIT_MEMBERSHIP_MIGRATION)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if claimed != 0 {
            // Preserve older registrations with installation, settings, or session evidence.
            // Detection alone used to write runtime paths for factory entries, so a
            // detected path is insufficient to retain a membership.
            sqlx::query(
                r#"WITH configured AS (
                       SELECT DISTINCT CASE agent_type
                           WHEN 'open_code' THEN 'opencode'
                           WHEN 'open_claw' THEN 'openclaw'
                           ELSE agent_type END AS agent_id
                       FROM agent_setting
                       WHERE installed_version IS NOT NULL OR env_json IS NOT NULL
                          OR config_json IS NOT NULL OR auto_approve_mode <> 'off'
                   )
                   DELETE FROM agent_membership AS member
                   WHERE source = 'built_in_profile' AND built_in = 1 AND retired = 0
                     AND NOT EXISTS (SELECT 1 FROM configured WHERE agent_id = member.agent_id)
                     AND NOT EXISTS (SELECT 1 FROM agent_installation WHERE agent_id = member.agent_id)
                     AND NOT EXISTS (SELECT 1 FROM agent_install_operation WHERE agent_id = member.agent_id)
                     AND NOT EXISTS (SELECT 1 FROM agent_session_default WHERE agent_id = member.agent_id)
                     AND NOT EXISTS (SELECT 1 FROM agent_config_binding WHERE agent_id = member.agent_id)
                     AND NOT EXISTS (SELECT 1 FROM provider_instances WHERE agent_id = member.agent_id)
                     AND NOT EXISTS (SELECT 1 FROM sessions WHERE agent_id = member.agent_id)
                     AND NOT EXISTS (SELECT 1 FROM conversation_agent_bindings WHERE agent_id = member.agent_id)"#,
            )
            .execute(&mut *tx)
            .await?;

            for kind in api_types::AgentKind::built_in_bar_order() {
                let id = kind.as_str();
                let legacy_id = match id {
                    "opencode" => "open_code",
                    "openclaw" => "open_claw",
                    _ => id,
                };
                sqlx::query(
                    r#"INSERT OR IGNORE INTO agent_membership
                           (agent_id, source, built_in, retired, enabled, position)
                       SELECT ?, 'built_in_profile', 1, 0, setting.enabled, setting.sort_order
                       FROM agent_setting AS setting
                       WHERE setting.agent_type IN (?, ?)
                         AND (setting.installed_version IS NOT NULL OR setting.env_json IS NOT NULL
                              OR setting.config_json IS NOT NULL OR setting.auto_approve_mode <> 'off'
                              OR EXISTS (SELECT 1 FROM sessions WHERE agent_id = ?))
                       ORDER BY (setting.agent_type = ?) DESC LIMIT 1"#,
                )
                .bind(id)
                .bind(id)
                .bind(legacy_id)
                .bind(id)
                .bind(id)
                .execute(&mut *tx)
                .await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }
}
