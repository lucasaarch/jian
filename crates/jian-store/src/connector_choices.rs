//! What an agent chose about a connector account it reaches: off, or only some of its tools.
//!
//! The same shape as an agent's skills (a switch per agent), for any plugin's account. No row is
//! no choice: on, every tool. A run reads the rows with [`Database::agent_connector_choices`]
//! and the plugin registry applies them, so a switched-off account or a tool left out never
//! reaches the model; hiding it in a screen would not be that.
//!
//! Setting a choice is for an account the agent reaches ([`Database::agent_connector_accounts`]);
//! for any other it is `false` and nothing is written. Who may set it is the caller's to check
//! (those who manage the agent), as for skills.

use sqlx::AssertSqlSafe;

use crate::agents::AgentId;
use crate::connectors::ConnectorAccountId;
use crate::{Database, StoreError, TenantCtx};

/// The most tools one choice lists.
pub const MAX_CHOSEN_TOOLS: usize = 500;
/// The longest tool name a choice may list, in characters.
pub const MAX_CHOSEN_TOOL_CHARS: usize = 128;

/// One agent's choice about one account.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConnectorChoice {
    /// The account it is about.
    pub account: ConnectorAccountId,
    /// Off: the agent gets nothing from the account.
    pub enabled: bool,
    /// The plugin's tool names the agent may have; `None` is every one.
    pub tools: Option<Vec<String>>,
}

/// The accounts the agent in `$1` reaches, in the words of `agent_connector_accounts`: a choice
/// is written only for one of them.
const REACHES: &str = "(c.scope = 'shared' OR EXISTS (SELECT 1 FROM connector_account_agents x \
                       WHERE x.account_id = c.id AND x.agent_id = $1))";

impl Database {
    /// The choices `agent` made, for the accounts it made one about. Like
    /// [`agent_connector_accounts`](Self::agent_connector_accounts), no caller: a run is the
    /// agent's.
    pub async fn agent_connector_choices(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
    ) -> Result<Vec<ConnectorChoice>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<(String, bool, Option<Vec<String>>)> = sqlx::query_as(
            "SELECT account_id, enabled, tools FROM agent_connector_choices \
             WHERE agent_id = $1 ORDER BY account_id",
        )
        .bind(agent.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read an agent's connector choices"))?;
        Ok(rows
            .into_iter()
            .map(|(account, enabled, tools)| ConnectorChoice {
                account: ConnectorAccountId::new(account),
                enabled,
                tools,
            })
            .collect())
    }

    /// Switches an account on or off for an agent; the tools chosen are kept for when it is on
    /// again. `false` when the agent does not reach the account.
    pub async fn set_agent_connector_enabled(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        account: &ConnectorAccountId,
        enabled: bool,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "switch a connector account for an agent";
        let mut tx = self.begin(ctx).await?;
        let written = sqlx::query(AssertSqlSafe(format!(
            "INSERT INTO agent_connector_choices (agent_id, account_id, enabled) \
             SELECT $1, c.id, $3 FROM connector_accounts c WHERE c.id = $2 AND {REACHES} \
             ON CONFLICT (agent_id, account_id) DO UPDATE SET enabled = EXCLUDED.enabled"
        )))
        .bind(agent.as_str())
        .bind(account.as_str())
        .bind(enabled)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(written == 1)
    }

    /// Limits the tools an agent gets from an account to `tools` (the plugin's own names), or
    /// to every one with `None`. Whether the account is on is left as it is. `false` when the
    /// agent does not reach the account.
    ///
    /// # Errors
    ///
    /// [`StoreError::InvalidWorkspace`] for a list longer than [`MAX_CHOSEN_TOOLS`] or a name
    /// that is empty or longer than [`MAX_CHOSEN_TOOL_CHARS`].
    pub async fn set_agent_connector_tools(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        account: &ConnectorAccountId,
        tools: Option<&[String]>,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "choose the tools of a connector account for an agent";
        let tools = tools.map(checked).transpose()?;
        let mut tx = self.begin(ctx).await?;
        let written = sqlx::query(AssertSqlSafe(format!(
            "INSERT INTO agent_connector_choices (agent_id, account_id, tools) \
             SELECT $1, c.id, $3 FROM connector_accounts c WHERE c.id = $2 AND {REACHES} \
             ON CONFLICT (agent_id, account_id) DO UPDATE SET tools = EXCLUDED.tools"
        )))
        .bind(agent.as_str())
        .bind(account.as_str())
        .bind(tools)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(written == 1)
    }
}

/// The names without repeats, in the order given.
fn checked(tools: &[String]) -> Result<Vec<String>, StoreError> {
    let mut out: Vec<String> = Vec::with_capacity(tools.len());
    for tool in tools {
        if tool.trim().is_empty() || tool.chars().count() > MAX_CHOSEN_TOOL_CHARS {
            return Err(StoreError::InvalidWorkspace(
                "a tool's name is 1 to 128 characters",
            ));
        }
        if !out.contains(tool) {
            out.push(tool.clone());
        }
    }
    if out.len() > MAX_CHOSEN_TOOLS {
        return Err(StoreError::InvalidWorkspace(
            "a choice lists at most 500 tools",
        ));
    }
    Ok(out)
}
