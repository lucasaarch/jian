//! Creating, reading and changing connector accounts.

use crate::agents::AgentId;
use crate::machines::{MAX_PAGE, Page};
use crate::secrets::Secret;
use crate::tokens::random_id;
use crate::{Database, StoreError, TenantCtx};
use serde_json::Value;
use sqlx::AssertSqlSafe;

use super::links::{scope_name, write_agents};
use super::{
    COLUMNS, ConnectorAccount, ConnectorAccountId, ConnectorAccountPatch, ConnectorScope,
    MAX_CONNECTOR_AGENTS, NewConnectorAccount, Row, SettingsRefusal, clean_label, clean_name,
    connector_secret_owner, fill, name_clash,
};

impl Database {
    /// The scope as written: no repeats, at least one agent when it lists any, every one an agent
    /// that exists and is not archived.
    async fn checked_scope(
        &self,
        ctx: &TenantCtx,
        scope: &ConnectorScope,
    ) -> Result<ConnectorScope, StoreError> {
        let ConnectorScope::Agents(list) = scope else {
            return Ok(ConnectorScope::Shared);
        };
        let mut distinct: Vec<AgentId> = Vec::new();
        for agent in list {
            if !distinct.contains(agent) {
                distinct.push(agent.clone());
            }
        }
        if distinct.is_empty() || distinct.len() > MAX_CONNECTOR_AGENTS {
            return Err(StoreError::InvalidWorkspace(
                "an account scoped to agents lists 1 to 200 of them",
            ));
        }
        for agent in &distinct {
            if !self.live_agent(ctx, agent).await? {
                return Err(StoreError::InvalidWorkspace("no such agent"));
            }
        }
        Ok(ConnectorScope::Agents(distinct))
    }

    /// Makes an account, with its secret in the vault when there is one.
    pub async fn create_connector_account(
        &self,
        ctx: &TenantCtx,
        new: &NewConnectorAccount,
        secret: Option<&Secret>,
    ) -> Result<ConnectorAccount, StoreError> {
        const ACTION: &str = "create a connector account";
        let name = clean_name(&new.name)?;
        let plugin = clean_label(&new.plugin, "a plugin id is lowercase letters and digits")?;
        let kind = clean_label(&new.kind, "an account kind is lowercase letters and digits")?;
        if !new.config.is_object() {
            return Err(StoreError::InvalidWorkspace(
                "an account's config is a JSON object",
            ));
        }
        let scope = self.checked_scope(ctx, &new.scope).await?;
        let id = ConnectorAccountId::new(random_id("cna_")?);
        // The secret first: an account is never there without the secret it was made with. A
        // failure after it takes the secret out again.
        if let Some(secret) = secret {
            self.vault()
                .put(ctx, &connector_secret_owner(&id), secret)
                .await?;
        }
        let written = async {
            let mut tx = self.begin(ctx).await?;
            // The key of the unique index is the SQL `lower()` of the name, whatever the plugin's
            // alphabet: the database decides what "the same name" is.
            sqlx::query(
                "INSERT INTO connector_accounts (id, plugin, kind, name, scope, config, unique_name) \
                 VALUES ($1, $2, $3, $4, $5, $6::text::jsonb, CASE WHEN $7::boolean THEN lower($4) END)",
            )
            .bind(id.as_str())
            .bind(&plugin)
            .bind(&kind)
            .bind(&name)
            .bind(scope_name(&scope))
            .bind(new.config.to_string())
            .bind(new.unique_name)
            .execute(&mut *tx)
            .await
            .map_err(name_clash(ACTION))?;
            write_agents(&mut tx, id.as_str(), &scope).await?;
            tx.commit().await.map_err(StoreError::query(ACTION))
        }
        .await;
        if let Err(error) = written {
            if secret.is_some() {
                let _ = self
                    .vault()
                    .discard(ctx, &connector_secret_owner(&id))
                    .await;
            }
            return Err(error);
        }
        self.connector_account(ctx, &id)
            .await?
            .ok_or(StoreError::Vanished)
    }

    /// Every account of one plugin in the home: what a webhook's handler reads to find the
    /// account a delivery is for.
    pub async fn plugin_connector_accounts(
        &self,
        ctx: &TenantCtx,
        plugin: &str,
    ) -> Result<Vec<ConnectorAccount>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM connector_accounts c WHERE c.plugin = $1 ORDER BY c.seq"
        )))
        .bind(plugin)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read the accounts of a plugin"))?;
        fill(&mut tx, rows).await
    }

    /// One account of the tenant.
    pub async fn connector_account(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
    ) -> Result<Option<ConnectorAccount>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM connector_accounts c WHERE c.id = $1"
        )))
        .bind(id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a connector account"))?;
        let Some(row) = row else { return Ok(None) };
        Ok(fill(&mut tx, vec![row]).await?.pop())
    }

    /// The tenant's accounts, oldest first, after `after` (a
    /// [`ConnectorAccount::seq`]) when given, at most `limit` (never more than [`MAX_PAGE`]).
    pub async fn list_connector_accounts(
        &self,
        ctx: &TenantCtx,
        after: Option<i64>,
        limit: u32,
    ) -> Result<Page<ConnectorAccount>, StoreError> {
        let limit = limit.clamp(1, MAX_PAGE);
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM connector_accounts c WHERE c.seq > $1 ORDER BY c.seq LIMIT $2"
        )))
        .bind(after.unwrap_or(0))
        .bind(i64::from(limit) + 1)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list connector accounts"))?;
        let mut items = fill(&mut tx, rows).await?;
        let more = items.len() > limit as usize;
        items.truncate(limit as usize);
        let next = if more {
            items.last().map(|a| a.seq)
        } else {
            None
        };
        Ok(Page { items, next })
    }

    /// Renames an account or changes its scope. `None` when there is no such account. The change
    /// is in force from the next run: a run reads its accounts when it starts.
    pub async fn update_connector_account(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
        patch: &ConnectorAccountPatch,
    ) -> Result<Option<ConnectorAccount>, StoreError> {
        let none = None::<fn(&Value) -> Result<(Value, Vec<AgentId>), ()>>;
        match self
            .update_connector_account_with(ctx, id, patch, none)
            .await?
        {
            Some(Ok(account)) => Ok(Some(account)),
            Some(Err(_)) => Err(StoreError::InvalidWorkspace("the change was refused")),
            None => Ok(None),
        }
    }

    /// [`update_connector_account`](Self::update_connector_account) and, in the same transaction,
    /// a change of the account's settings: `settings` gets the stored config, read under the
    /// account's row lock so two changes at once take turns, and answers the next config (a JSON
    /// object) with the agents it names, or why not. Each agent must exist and be reached by the
    /// account as it is after this change. A refusal keeps nothing of it, rename included.
    pub async fn update_connector_account_with<E>(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
        patch: &ConnectorAccountPatch,
        settings: Option<impl FnOnce(&Value) -> Result<(Value, Vec<AgentId>), E>>,
    ) -> Result<Option<Result<ConnectorAccount, SettingsRefusal<E>>>, StoreError> {
        const ACTION: &str = "change a connector account";
        let name = patch.name.as_deref().map(clean_name).transpose()?;
        let scope = match &patch.scope {
            Some(scope) => Some(self.checked_scope(ctx, scope).await?),
            None => None,
        };
        let mut tx = self.begin(ctx).await?;
        let current: Option<(String,)> =
            sqlx::query_as("SELECT config::text FROM connector_accounts WHERE id = $1 FOR UPDATE")
                .bind(id.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        let Some((config,)) = current else {
            return Ok(None);
        };
        // `None` keeps the key of an account the caller knows nothing of, renamed along with it.
        sqlx::query(
            "UPDATE connector_accounts SET name = COALESCE($2, name), \
             scope = COALESCE($3, scope), \
             unique_name = CASE WHEN $4::boolean IS NULL \
                 THEN CASE WHEN unique_name IS NULL THEN NULL ELSE lower(COALESCE($2, name)) END \
                 WHEN $4::boolean THEN lower(COALESCE($2, name)) END, \
             updated_at = now() WHERE id = $1",
        )
        .bind(id.as_str())
        .bind(name)
        .bind(scope.as_ref().map(scope_name))
        .bind(patch.unique_name)
        .execute(&mut *tx)
        .await
        .map_err(name_clash(ACTION))?;
        if let Some(scope) = &scope {
            write_agents(&mut tx, id.as_str(), scope).await?;
        }
        if let Some(settings) = settings {
            let config: Value = serde_json::from_str(&config).map_err(|_| {
                StoreError::InvalidWorkspace("an account's config is a JSON object")
            })?;
            let (next, agents) = match settings(&config) {
                Ok(made) => made,
                Err(refusal) => return Ok(Some(Err(SettingsRefusal::Refused(refusal)))),
            };
            if !next.is_object() {
                return Err(StoreError::InvalidWorkspace(
                    "an account's config is a JSON object",
                ));
            }
            for agent in agents {
                let live: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM agents WHERE id = $1 AND archived_at IS NULL)",
                )
                .bind(agent.as_str())
                .fetch_one(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
                if !live {
                    return Ok(Some(Err(SettingsRefusal::NoSuchAgent(agent))));
                }
                let reached: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM connector_accounts c WHERE c.id = $1 AND ( \
                       c.scope = 'shared' OR EXISTS (SELECT 1 FROM connector_account_agents x \
                       WHERE x.account_id = c.id AND x.agent_id = $2)))",
                )
                .bind(id.as_str())
                .bind(agent.as_str())
                .fetch_one(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
                if !reached {
                    return Ok(Some(Err(SettingsRefusal::AgentNotReached(agent))));
                }
            }
            sqlx::query("UPDATE connector_accounts SET config = $2::text::jsonb WHERE id = $1")
                .bind(id.as_str())
                .bind(next.to_string())
                .execute(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        }
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(self.connector_account(ctx, id).await?.map(Ok))
    }

    /// Replaces an account's settings (never its secret). `None` when there is no such account.
    /// It is for a plugin's own route to change one setting it owns, with the rest of the object
    /// kept.
    pub async fn set_connector_config(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
        config: &Value,
    ) -> Result<Option<ConnectorAccount>, StoreError> {
        const ACTION: &str = "change a connector account's settings";
        if self.connector_account(ctx, id).await?.is_none() {
            return Ok(None);
        }
        if !config.is_object() {
            return Err(StoreError::InvalidWorkspace(
                "an account's config is a JSON object",
            ));
        }
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE connector_accounts SET config = $2::text::jsonb, updated_at = now() \
             WHERE id = $1",
        )
        .bind(id.as_str())
        .bind(config.to_string())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.connector_account(ctx, id).await
    }

    /// Replaces an account's settings and its secret together: a secret of `None` is removed. The
    /// secret goes first, as when the account is made. `None` when there is no such account.
    /// Calling it again with the old values is how a change that did not work is taken back.
    pub async fn replace_connector(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
        config: &Value,
        secret: Option<&Secret>,
    ) -> Result<Option<ConnectorAccount>, StoreError> {
        if self.connector_account(ctx, id).await?.is_none() {
            return Ok(None);
        }
        let owner = connector_secret_owner(id);
        match secret {
            Some(secret) => self.vault().put(ctx, &owner, secret).await?,
            None => {
                self.vault().discard(ctx, &owner).await?;
            }
        }
        self.set_connector_config(ctx, id, config).await
    }

    /// Deletes an account and its secret. `false` when there is no such account.
    pub async fn delete_connector_account(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "delete a connector account";
        if self.connector_account(ctx, id).await?.is_none() {
            return Ok(false);
        }
        let mut tx = self.begin(ctx).await?;
        sqlx::query("DELETE FROM connector_accounts WHERE id = $1")
            .bind(id.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.vault()
            .discard(ctx, &connector_secret_owner(id))
            .await?;
        // A plugin's server keeps the values filled in for it beside its secret.
        self.vault()
            .discard(ctx, &crate::plugin_installs::plugin_fields_owner(id))
            .await?;
        Ok(true)
    }
}
