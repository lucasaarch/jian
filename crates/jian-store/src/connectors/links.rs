//! Which agents use a connector account, its secret, and the import of the old Jian's.

use crate::agents::AgentId;
use crate::legacy::ImportOutcome;
use crate::secrets::Secret;
use crate::tokens::random_id;
use crate::{Database, StoreError, TenantCtx};
use sqlx::AssertSqlSafe;

use super::{
    COLUMNS, ConnectorAccount, ConnectorAccountId, ConnectorScope, LegacyConnector,
    MAX_CONNECTOR_NAME_CHARS, Row, connector_secret_owner, fill,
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

    /// Imports one MCP server of the old Jian as a `shared` account made by `owner`, and brings
    /// the secret the `secrets` import left under `mcp:<name>` to the account. A second run
    /// writes no second account; it only brings a secret that was not there yet.
    pub async fn import_connector(
        &self,
        ctx: &TenantCtx,
        legacy: &LegacyConnector,
    ) -> Result<ImportOutcome, StoreError> {
        const ACTION: &str = "import a connector account";
        let mut tx = self.begin(ctx).await?;
        sqlx::query("LOCK TABLE connector_accounts IN SHARE ROW EXCLUSIVE MODE")
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        let held: Option<String> =
            sqlx::query_scalar("SELECT id FROM connector_accounts WHERE legacy_id = $1")
                .bind(&legacy.name)
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        let (id, outcome) = if let Some(id) = held {
            (ConnectorAccountId::new(id), ImportOutcome::AlreadyThere)
        } else {
            let id = ConnectorAccountId::new(random_id("cna_")?);
            let config = if legacy.server.is_object() {
                legacy.server.to_string()
            } else {
                "{}".to_owned()
            };
            sqlx::query(
                "INSERT INTO connector_accounts (id, plugin, kind, name, scope, config, \
                        created_at, updated_at, legacy_id) \
                     VALUES ($1, 'mcp', 'server', $2, 'shared', $3::text::jsonb, \
                        $4::timestamptz, $5::timestamptz, $6)",
            )
            .bind(id.as_str())
            .bind(repaired_name(&legacy.name))
            .bind(config)
            .bind(&legacy.created_at)
            .bind(&legacy.updated_at)
            .bind(&legacy.name)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
            (id, ImportOutcome::Imported)
        };
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        let vault = self.vault();
        let owner_key = connector_secret_owner(&id);
        if vault.read(ctx, &owner_key).await?.is_none()
            && let Some(secret) = vault.read(ctx, &format!("mcp:{}", legacy.name)).await?
        {
            vault.put(ctx, &owner_key, &secret).await?;
        }
        Ok(outcome)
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

/// An old key made to fit a name: a key the new rules would refuse (empty, too long, with control
/// characters) must not stop a person's import.
fn repaired_name(name: &str) -> String {
    let name: String = name
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_CONNECTOR_NAME_CHARS)
        .collect();
    let name = name.trim();
    if name.is_empty() {
        "MCP server".to_owned()
    } else {
        name.to_owned()
    }
}
