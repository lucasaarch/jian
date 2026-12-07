//! Which plugin skills an agent has: every one, unless a row switched it off for the agent.

use serde_json::Value;

use crate::agents::AgentId;
use crate::{Database, StoreError, TenantCtx};

use super::{PluginInstallId, PluginSkill};

/// One plugin skill as an agent has it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentPluginSkill {
    /// The install it belongs to.
    pub install: PluginInstallId,
    /// The plugin's name: the skill is offered as `<plugin>:<skill>`.
    pub plugin: String,
    /// The skill.
    pub skill: PluginSkill,
    /// Whether the agent has it; off only when switched off for it.
    pub enabled: bool,
}

/// Metadata for a workspace catalog row, without the skill's Markdown or companion files.
pub struct PluginSkillEntry {
    /// The installation id.
    pub install: PluginInstallId,
    /// The plugin name.
    pub plugin: String,
    /// The name of the skill within the plugin.
    pub name: String,
    /// When to use it.
    pub description: String,
}

impl Database {
    /// Every installed plugin's skills, each with whether `agent` has it, by plugin then skill.
    /// Like [`agent_connector_choices`](Self::agent_connector_choices), no caller: a run is the
    /// agent's, and a route checks the agent first.
    pub async fn agent_plugin_skills(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
    ) -> Result<Vec<AgentPluginSkill>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<(String, String, String, String, String, Value, bool)> = sqlx::query_as(
            "SELECT p.id, p.name, s.name, s.description, s.instructions, s.files, \
             NOT EXISTS (SELECT 1 FROM agent_plugin_skills_off o WHERE o.agent_id = $1 \
                 AND o.install_id = s.install_id AND o.skill = s.name) \
             FROM plugin_skills s JOIN plugin_installs p ON p.id = s.install_id \
             ORDER BY p.name, s.name",
        )
        .bind(agent.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read an agent's plugin skills"))?;
        Ok(rows
            .into_iter()
            .map(
                |(install, plugin, name, description, instructions, files, enabled)| {
                    AgentPluginSkill {
                        install: PluginInstallId::new(install),
                        plugin,
                        skill: PluginSkill {
                            name,
                            description,
                            instructions,
                            files: serde_json::from_value(files).unwrap_or_default(),
                        },
                        enabled,
                    }
                },
            )
            .collect())
    }

    /// Lists the installed plugin skills for the workspace catalog.
    pub async fn workspace_plugin_skills(
        &self,
        ctx: &TenantCtx,
    ) -> Result<Vec<PluginSkillEntry>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<(String, String, String, String)> = sqlx::query_as(
            "SELECT p.id, p.name, s.name, s.description \
             FROM plugin_skills s JOIN plugin_installs p ON p.id = s.install_id \
             ORDER BY p.name, s.name",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read workspace plugin skills"))?;
        Ok(rows
            .into_iter()
            .map(|(install, plugin, name, description)| PluginSkillEntry {
                install: PluginInstallId::new(install),
                plugin,
                name,
                description,
            })
            .collect())
    }

    /// Reads one installed plugin skill's Markdown and catalog metadata together.
    pub async fn workspace_plugin_skill(
        &self,
        ctx: &TenantCtx,
        install: &PluginInstallId,
        name: &str,
    ) -> Result<Option<(PluginSkillEntry, String)>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<(String, String, String)> = sqlx::query_as(
            "SELECT p.name, s.description, s.instructions \
             FROM plugin_skills s JOIN plugin_installs p ON p.id = s.install_id \
             WHERE s.install_id = $1 AND s.name = $2",
        )
        .bind(install.as_str())
        .bind(name)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a workspace plugin skill"))?;
        Ok(row.map(|(plugin, description, instructions)| {
            (
                PluginSkillEntry {
                    install: install.clone(),
                    plugin,
                    name: name.to_owned(),
                    description,
                },
                instructions,
            )
        }))
    }

    /// Switches one plugin skill on or off for an agent. `false`, with nothing written, when the
    /// agent is not a live agent of the home or the plugin has no such skill.
    pub async fn set_agent_plugin_skill(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        install: &PluginInstallId,
        skill: &str,
        enabled: bool,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "switch a plugin skill for an agent";
        let mut tx = self.begin(ctx).await?;
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM agents WHERE id = $1 AND archived_at IS NULL) \
             AND EXISTS (SELECT 1 FROM plugin_skills WHERE install_id = $2 AND name = $3)",
        )
        .bind(agent.as_str())
        .bind(install.as_str())
        .bind(skill)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if !exists {
            return Ok(false);
        }
        let statement = if enabled {
            "DELETE FROM agent_plugin_skills_off WHERE agent_id = $1 AND install_id = $2 \
             AND skill = $3"
        } else {
            "INSERT INTO agent_plugin_skills_off (agent_id, install_id, skill) \
             VALUES ($1, $2, $3) ON CONFLICT DO NOTHING"
        };
        sqlx::query(statement)
            .bind(agent.as_str())
            .bind(install.as_str())
            .bind(skill)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(true)
    }
}
