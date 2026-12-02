//! Connector accounts: a sign-in to a service, made by a plugin, and which agents reach it.
//!
//! An account is `shared` (every agent of the home reaches it) or scoped to a list of agents.
//! Whoever is signed in to the home sees and changes every account. Which accounts an agent
//! reaches in a run is [`Database::agent_connector_accounts`]: an account out of its scope is not
//! in the answer.
//!
//! The account's secret is never in this module's rows: it is stored under
//! [`connector_secret_owner`], read only by [`Database::connector_account_secret`], and discarded
//! with the account.

use serde_json::Value;
use sqlx::AssertSqlSafe;

use crate::agents::{AgentId, clean};
use crate::legacy::ImportOutcome;
use crate::machines::{MAX_PAGE, Page, iso};
use crate::secrets::Secret;
use crate::tokens::{random_id, subject_id};
use crate::{Database, StoreError, TenantCtx};

subject_id! {
    /// A connector account of a tenant.
    ConnectorAccountId,
}

/// The most characters of an account's name.
pub const MAX_CONNECTOR_NAME_CHARS: usize = 80;
/// The most agents an account may list.
pub const MAX_CONNECTOR_AGENTS: usize = 200;

/// Which agents reach an account.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConnectorScope {
    /// Every agent of the workspace.
    Shared,
    /// Only these.
    Agents(Vec<AgentId>),
}

/// One connector account as stored. Its secret is not here.
#[derive(Clone, Debug, PartialEq)]
pub struct ConnectorAccount {
    /// Its id.
    pub id: ConnectorAccountId,
    /// Where it sits in the tenant's list: a number that only grows, used as the page cursor.
    pub seq: i64,
    /// The plugin that runs it (`mcp`, `linear`).
    pub plugin: String,
    /// Which way of signing in to that plugin's service it is.
    pub kind: String,
    /// What it is called.
    pub name: String,
    /// Who reaches it.
    pub scope: ConnectorScope,
    /// What the plugin keeps beside the secret: an address, a workspace name. Never a secret.
    pub config: Value,
    /// When it was made, UTC ISO 8601.
    pub created_at: String,
    /// When it last changed, UTC ISO 8601.
    pub updated_at: String,
}

/// An account to make.
#[derive(Clone, Debug)]
pub struct NewConnectorAccount {
    /// The plugin that runs it.
    pub plugin: String,
    /// Its kind of sign-in.
    pub kind: String,
    /// What it is called.
    pub name: String,
    /// Who reaches it.
    pub scope: ConnectorScope,
    /// What is kept beside the secret; a JSON object.
    pub config: Value,
    /// The plugin wants the names of its accounts to be unique, whatever the capitals: a name
    /// that is taken is a [`StoreError::Conflict`].
    pub unique_name: bool,
}

/// What to change of an account; what is `None` stays.
#[derive(Clone, Debug, Default)]
pub struct ConnectorAccountPatch {
    /// A new name.
    pub name: Option<String>,
    /// A new scope, replacing the old one.
    pub scope: Option<ConnectorScope>,
    /// The account's plugin wants unique names (see [`NewConnectorAccount::unique_name`]), so a
    /// new name is checked against the plugin's other accounts.
    pub unique_name: bool,
}

/// An account of the old Jian's `mcp_servers`.
#[derive(Clone, Debug)]
pub struct LegacyConnector {
    /// The old row's name, which was its key: kept in `legacy_id`.
    pub name: String,
    /// The old `server` JSON: an address or a command, no secret.
    pub server: Value,
    /// `created_at`.
    pub created_at: String,
    /// `updated_at`.
    pub updated_at: String,
}

/// Where an account's secret is in the vault.
pub fn connector_secret_owner(id: &ConnectorAccountId) -> String {
    format!("connector:{id}")
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    seq: i64,
    plugin: String,
    kind: String,
    name: String,
    scope: String,
    config: String,
    created_at: String,
    updated_at: String,
}

const COLUMNS: &str = concat!(
    "c.id, c.seq, c.plugin, c.kind, c.name, c.scope, c.config::text AS config, ",
    iso!("c.created_at"),
    " AS created_at, ",
    iso!("c.updated_at"),
    " AS updated_at"
);

impl Row {
    fn into_account(self, agents: Vec<AgentId>) -> Result<ConnectorAccount, StoreError> {
        let scope = match self.scope.as_str() {
            "shared" => ConnectorScope::Shared,
            "agents" => ConnectorScope::Agents(agents),
            _ => {
                return Err(StoreError::InvalidWorkspace(
                    "a stored connector account has an unknown scope",
                ));
            }
        };
        Ok(ConnectorAccount {
            id: ConnectorAccountId::new(self.id),
            seq: self.seq,
            plugin: self.plugin,
            kind: self.kind,
            name: self.name,
            scope,
            config: serde_json::from_str(&self.config).unwrap_or(Value::Null),
            created_at: self.created_at,
            updated_at: self.updated_at,
        })
    }
}

/// The agents an account lists.
async fn listed_agents(
    tx: &mut sqlx::PgConnection,
    account: &str,
) -> Result<Vec<AgentId>, StoreError> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT agent_id FROM connector_account_agents WHERE account_id = $1 ORDER BY agent_id",
    )
    .bind(account)
    .fetch_all(&mut *tx)
    .await
    .map_err(StoreError::query("read an account's agents"))?;
    Ok(ids.into_iter().map(AgentId::new).collect())
}

async fn fill(
    tx: &mut sqlx::PgConnection,
    rows: Vec<Row>,
) -> Result<Vec<ConnectorAccount>, StoreError> {
    let mut accounts = Vec::with_capacity(rows.len());
    for row in rows {
        let agents = if row.scope == "agents" {
            listed_agents(&mut *tx, &row.id).await?
        } else {
            Vec::new()
        };
        accounts.push(row.into_account(agents)?);
    }
    Ok(accounts)
}

/// Refuses `name` when another account of `plugin` has it, whatever the capitals. The check and
/// the write that follows it in `tx` are serialised per tenant, plugin and name, so two requests
/// for one name cannot both pass.
async fn require_free_name(
    tx: &mut sqlx::PgConnection,
    ctx: &TenantCtx,
    (plugin, name): (&str, &str),
    except: Option<&str>,
) -> Result<(), StoreError> {
    const ACTION: &str = "check an account's name";
    let key = format!(
        "connector-name:{}:{plugin}:{}",
        ctx.id(),
        name.to_lowercase()
    );
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(key)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
    let taken: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM connector_accounts \
         WHERE plugin = $1 AND lower(name) = lower($2) AND id <> COALESCE($3, '') LIMIT 1",
    )
    .bind(plugin)
    .bind(name)
    .bind(except)
    .fetch_optional(&mut *tx)
    .await
    .map_err(StoreError::query(ACTION))?;
    if taken.is_some() {
        return Err(StoreError::Conflict(
            "an account of this service already has that name",
        ));
    }
    Ok(())
}

fn clean_name(name: &str) -> Result<String, StoreError> {
    const WHAT: &str = "an account's name is 1 to 80 characters";
    let name = clean(name, MAX_CONNECTOR_NAME_CHARS, WHAT)?;
    if name.is_empty() || name.contains('\n') {
        return Err(StoreError::InvalidWorkspace(WHAT));
    }
    Ok(name)
}

/// A plugin id or a kind: lowercase letters, digits, `-` and `_`, at most 64.
fn clean_label(text: &str, what: &'static str) -> Result<String, StoreError> {
    let ok = !text.is_empty()
        && text.len() <= 64
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_');
    if ok {
        Ok(text.to_owned())
    } else {
        Err(StoreError::InvalidWorkspace(what))
    }
}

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
            if new.unique_name {
                require_free_name(&mut tx, ctx, (&plugin, &name), None).await?;
            }
            sqlx::query(
                "INSERT INTO connector_accounts (id, plugin, kind, name, scope, config) \
                 VALUES ($1, $2, $3, $4, $5, $6::text::jsonb)",
            )
            .bind(id.as_str())
            .bind(&plugin)
            .bind(&kind)
            .bind(&name)
            .bind(scope_name(&scope))
            .bind(new.config.to_string())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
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
        const ACTION: &str = "change a connector account";
        let Some(current) = self.connector_account(ctx, id).await? else {
            return Ok(None);
        };
        let name = patch.name.as_deref().map(clean_name).transpose()?;
        let scope = match &patch.scope {
            Some(scope) => Some(self.checked_scope(ctx, scope).await?),
            None => None,
        };
        let mut tx = self.begin(ctx).await?;
        if let (true, Some(name)) = (patch.unique_name, &name) {
            require_free_name(&mut tx, ctx, (&current.plugin, name), Some(id.as_str())).await?;
        }
        sqlx::query(
            "UPDATE connector_accounts SET name = COALESCE($2, name), \
             scope = COALESCE($3, scope), updated_at = now() WHERE id = $1",
        )
        .bind(id.as_str())
        .bind(name)
        .bind(scope.as_ref().map(scope_name))
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if let Some(scope) = &scope {
            write_agents(&mut tx, id.as_str(), scope).await?;
        }
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.connector_account(ctx, id).await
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

    /// Changes an account's settings from what they are now: `change` gets the stored config and
    /// answers the next one (a JSON object) or why not. The account's row is locked from the read
    /// to the write, so two changes at once take turns and the second sees the first's result.
    /// `Ok(None)` when there is no such account.
    pub async fn change_connector_config<E>(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
        change: impl FnOnce(&Value) -> Result<Value, E>,
    ) -> Result<Option<Result<ConnectorAccount, E>>, StoreError> {
        const ACTION: &str = "change a connector account's settings";
        let mut tx = self.begin(ctx).await?;
        let current: Option<(String,)> =
            sqlx::query_as("SELECT config::text FROM connector_accounts WHERE id = $1 FOR UPDATE")
                .bind(id.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        let Some((current,)) = current else {
            return Ok(None);
        };
        let current: Value = serde_json::from_str(&current)
            .map_err(|_| StoreError::InvalidWorkspace("an account's config is a JSON object"))?;
        let next = match change(&current) {
            Ok(next) => next,
            Err(refusal) => return Ok(Some(Err(refusal))),
        };
        if !next.is_object() {
            return Err(StoreError::InvalidWorkspace(
                "an account's config is a JSON object",
            ));
        }
        sqlx::query(
            "UPDATE connector_accounts SET config = $2::text::jsonb, updated_at = now() \
             WHERE id = $1",
        )
        .bind(id.as_str())
        .bind(next.to_string())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(self.connector_account(ctx, id).await?.map(Ok))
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
        Ok(true)
    }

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

fn scope_name(scope: &ConnectorScope) -> &'static str {
    match scope {
        ConnectorScope::Shared => "shared",
        ConnectorScope::Agents(_) => "agents",
    }
}

/// Replaces the account's agents with the scope's, in the caller's transaction.
async fn write_agents(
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
