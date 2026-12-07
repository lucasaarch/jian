//! Which skills are off, and which an agent has.

use crate::{AgentId, Database, StoreError, TenantCtx};

use super::{AgentSkills, Row, SKILL_COLUMNS, Skill, by_name, off, valid_skill_name};

impl Database {
    /// The skills switched off in the home, by name.
    pub async fn skills_off(&self, ctx: &TenantCtx) -> Result<Vec<String>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        off(&mut tx).await
    }

    /// Switches a skill on or off in the home. `false` when it is not `builtin` and the
    /// library has no such skill. The caller checks a built-in's name against its catalog first,
    /// which the store does not know.
    pub async fn switch_skill(
        &self,
        ctx: &TenantCtx,
        name: &str,
        builtin: bool,
        on: bool,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "switch a skill";
        let mut tx = self.begin(ctx).await?;
        if !builtin {
            // Held, so one that is being deleted leaves no name behind it.
            sqlx::query("SELECT id FROM skills WHERE name = $1 FOR UPDATE")
                .bind(name)
                .execute(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
            if by_name(&mut tx, name).await?.is_none() {
                return Ok(false);
            }
        }
        let statement = if on {
            "DELETE FROM skills_off WHERE name = $1"
        } else {
            "INSERT INTO skills_off (name) VALUES ($1) ON CONFLICT DO NOTHING"
        };
        sqlx::query(statement)
            .bind(name)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(true)
    }

    /// What an agent uses: the library skills switched on for it and the built-in ones switched
    /// off. Trusts the caller to have checked the agent (the routes do; the runtime acts as it).
    pub async fn agent_skills(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
    ) -> Result<AgentSkills, StoreError> {
        const ACTION: &str = "read an agent's skills";
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT {SKILL_COLUMNS} FROM skills s \
             WHERE EXISTS (SELECT 1 FROM agent_skills a WHERE a.skill_id = s.id AND a.agent_id = $1) \
             ORDER BY s.seq"
        )))
        .bind(agent.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let disabled_builtins: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM agent_builtin_skills_off WHERE agent_id = $1 ORDER BY name",
        )
        .bind(agent.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        Ok(AgentSkills {
            library: rows
                .into_iter()
                .map(Skill::try_from)
                .collect::<Result<_, _>>()?,
            disabled_builtins,
            off: off(&mut tx).await?,
        })
    }

    /// The shared library, excluding the skills explicitly turned off for this agent.
    pub async fn workspace_agent_skills(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
    ) -> Result<AgentSkills, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT {SKILL_COLUMNS} FROM skills s \
             WHERE NOT EXISTS (SELECT 1 FROM agent_library_skills_off a \
                 WHERE a.skill_id = s.id AND a.agent_id = $1) ORDER BY s.seq"
        )))
        .bind(agent.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read an agent's workspace skills"))?;
        Ok(AgentSkills {
            library: rows
                .into_iter()
                .map(Skill::try_from)
                .collect::<Result<_, _>>()?,
            disabled_builtins: Vec::new(),
            off: off(&mut tx).await?,
        })
    }

    /// Changes which shared library skills this agent may use. Newly created skills start on.
    pub async fn set_workspace_agent_skill(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        name: &str,
        enabled: bool,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "switch a workspace skill for an agent";
        let mut tx = self.begin(ctx).await?;
        let id: Option<String> =
            sqlx::query_scalar("SELECT id FROM skills WHERE name = $1 FOR UPDATE")
                .bind(name)
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        let Some(id) = id else {
            return Ok(false);
        };
        let statement = if enabled {
            "DELETE FROM agent_library_skills_off WHERE agent_id = $1 AND skill_id = $2"
        } else {
            "INSERT INTO agent_library_skills_off (agent_id, skill_id) VALUES ($1, $2) \
             ON CONFLICT DO NOTHING"
        };
        sqlx::query(statement)
            .bind(agent.as_str())
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(true)
    }

    /// Switches a library skill on or off for an agent. `false` when the library has no such
    /// skill. Same trust in the caller as [`agent_skills`](Self::agent_skills).
    pub async fn set_agent_skill(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        name: &str,
        enabled: bool,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "switch a skill for an agent";
        let mut tx = self.begin(ctx).await?;
        let Some(held) = by_name(&mut tx, name).await? else {
            return Ok(false);
        };
        let statement = if enabled {
            "INSERT INTO agent_skills (agent_id, skill_id) VALUES ($1, $2) ON CONFLICT DO NOTHING"
        } else {
            "DELETE FROM agent_skills WHERE agent_id = $1 AND skill_id = $2"
        };
        sqlx::query(statement)
            .bind(agent.as_str())
            .bind(held.id.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(true)
    }

    /// Switches a built-in skill on or off for an agent. The store does not know the built-in
    /// names: the caller checks `name` against its catalog first.
    pub async fn set_agent_builtin_skill(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        name: &str,
        enabled: bool,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "switch a built-in skill for an agent";
        if !valid_skill_name(name) {
            return Err(StoreError::InvalidWorkspace(
                "a skill's name is 1 to 64 lowercase letters, digits, hyphens or underscores",
            ));
        }
        let mut tx = self.begin(ctx).await?;
        let statement = if enabled {
            "DELETE FROM agent_builtin_skills_off WHERE agent_id = $1 AND name = $2"
        } else {
            "INSERT INTO agent_builtin_skills_off (agent_id, name) VALUES ($1, $2) \
             ON CONFLICT DO NOTHING"
        };
        sqlx::query(statement)
            .bind(agent.as_str())
            .bind(name)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }
}
