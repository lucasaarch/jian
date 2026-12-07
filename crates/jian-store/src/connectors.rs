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

mod accounts;
mod links;
mod state;

use serde_json::Value;

use crate::StoreError;
use crate::agents::{AgentId, clean};
use crate::machines::iso;
use crate::tokens::subject_id;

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
    /// Every agent of the home.
    Shared,
    /// Only these.
    Agents(Vec<AgentId>),
}

/// Whether an account works, as its service last said (through the relay).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ConnectorAccountState {
    /// It gives its tools and takes its events.
    #[default]
    Active,
    /// Its service suspended it: it keeps its settings and agents, but gives no tools and takes
    /// no events until the service lifts the suspension.
    Suspended,
}

impl ConnectorAccountState {
    /// The word the column holds.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Suspended => "suspended",
        }
    }

    fn parse(text: &str) -> Result<Self, StoreError> {
        match text {
            "active" => Ok(Self::Active),
            "suspended" => Ok(Self::Suspended),
            _ => Err(StoreError::InvalidWorkspace(
                "a stored connector account has an unknown state",
            )),
        }
    }
}

/// One connector account as stored. Its secret is not here.
#[derive(Clone, Debug, PartialEq)]
pub struct ConnectorAccount {
    /// Its id.
    pub id: ConnectorAccountId,
    /// Where it sits in the tenant's list: a number that only grows, used as the page cursor.
    pub seq: i64,
    /// The id of the plugin that runs it.
    pub plugin: String,
    /// Which way of signing in to that plugin's service it is.
    pub kind: String,
    /// What it is called.
    pub name: String,
    /// Who reaches it.
    pub scope: ConnectorScope,
    /// What the plugin keeps beside the secret: an address, a display name. Never a secret.
    pub config: Value,
    /// Whether it works; a suspended one is inert.
    pub state: ConnectorAccountState,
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
    /// Whether the account's plugin wants unique names (see [`NewConnectorAccount::unique_name`]);
    /// `None` when the caller does not know the plugin and leaves the account as it is.
    pub unique_name: Option<bool>,
}

/// Why a change of an account's settings did not go through: nothing of the change, the rename
/// and scope with it, was kept.
#[derive(Debug, PartialEq, Eq)]
pub enum SettingsRefusal<E> {
    /// The change itself refused the settings.
    Refused(E),
    /// The settings name an agent the home does not have.
    NoSuchAgent(AgentId),
    /// The settings name an agent the account does not reach.
    AgentNotReached(AgentId),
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
    state: String,
    created_at: String,
    updated_at: String,
}

const COLUMNS: &str = concat!(
    "c.id, c.seq, c.plugin, c.kind, c.name, c.scope, c.config::text AS config, c.state, ",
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
            state: ConnectorAccountState::parse(&self.state)?,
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

/// A statement that wrote an account: the unique index on `unique_name` refusing it is a conflict
/// the caller can say, not a failure of the store.
fn name_clash(action: &'static str) -> impl FnOnce(sqlx::Error) -> StoreError {
    move |source| {
        let unique = source
            .as_database_error()
            .and_then(sqlx::error::DatabaseError::code)
            .is_some_and(|code| code == "23505");
        if unique {
            StoreError::Conflict("an account of this service already has that name")
        } else {
            StoreError::query(action)(source)
        }
    }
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
