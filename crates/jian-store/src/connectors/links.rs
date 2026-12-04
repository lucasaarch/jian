//! Which agents use a connector account and its secret.

use crate::agents::AgentId;
use crate::secrets::Secret;
use crate::{Database, StoreError, TenantCtx};
use sqlx::AssertSqlSafe;

use super::{
    COLUMNS, ConnectorAccount, ConnectorAccountId, ConnectorScope, Row, connector_secret_owner,
    fill,
};

impl Database {
    /// The accounts `agent` reaches: the shared ones and those that list it, oldest first. The
    /// one place a run's tools come from.
    pub async fn agent_connector_accounts(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
    ) -> Result<Vec<ConnectorAccount>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM connector_accounts c WHERE c.scope = 'shared' OR EXISTS \
             (SELECT 1 FROM connector_account_agents x WHERE x.account_id = c.id AND x.agent_id = $1) \
             ORDER BY c.seq"
        )))
        .bind(agent.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read an agent's connector accounts"))?;
        fill(&mut tx, rows).await
    }

    /// The agents that reach an account, archived ones left out: who a webhook's event is for.
    pub async fn connector_account_agents(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
    ) -> Result<Vec<AgentId>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT a.id FROM agents a WHERE a.archived_at IS NULL AND ( \
               EXISTS (SELECT 1 FROM connector_accounts c WHERE c.id = $1 AND c.scope = 'shared') \
               OR EXISTS (SELECT 1 FROM connector_account_agents x \
                          WHERE x.account_id = $1 AND x.agent_id = a.id)) ORDER BY a.seq",
        )
        .bind(id.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read the agents of a connector account"))?;
        Ok(ids.into_iter().map(AgentId::new).collect())
    }

    /// An account's secret, for the host that runs a plugin's tool. `None` when it has none.
    pub async fn connector_account_secret(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
    ) -> Result<Option<Secret>, StoreError> {
        self.vault().read(ctx, &connector_secret_owner(id)).await
    }

    /// Puts a new secret in an account's place in the vault, for a sign-in done again. `false`
    /// when there is no such account.
    pub async fn replace_connector_secret(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
        secret: &Secret,
    ) -> Result<bool, StoreError> {
        if self.connector_account(ctx, id).await?.is_none() {
            return Ok(false);
        }
        self.vault()
            .put(ctx, &connector_secret_owner(id), secret)
            .await?;
        Ok(true)
    }
}

pub(super) fn scope_name(scope: &ConnectorScope) -> &'static str {
    match scope {
        ConnectorScope::Shared => "shared",
        ConnectorScope::Agents(_) => "agents",
    }
}

/// Replaces the account's agents with the scope's, in the caller's transaction.
pub(super) async fn write_agents(
    tx: &mut sqlx::PgConnection,
    account: &str,
    scope: &ConnectorScope,
) -> Result<(), StoreError> {
    const ACTION: &str = "write a connector account's agents";
    sqlx::query("DELETE FROM connector_account_agents WHERE account_id = $1")
        .bind(account)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
    if let ConnectorScope::Agents(agents) = scope {
        for agent in agents {
            sqlx::query(
                "INSERT INTO connector_account_agents (account_id, agent_id) VALUES ($1, $2)",
            )
            .bind(account)
            .bind(agent.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        }
    }
    Ok(())
}
