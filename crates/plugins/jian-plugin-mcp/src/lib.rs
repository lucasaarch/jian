//! MCP as a plugin: each MCP server is one account of the `mcp` plugin, and its tools are the
//! account's tools.
//!
//! It does not own a database, a secret or a socket. Everything goes through the
//! [`AccountContext`] the host gives: the account's one vault secret (header values, OAuth
//! tokens), and outbound HTTP, which is where the host refuses private addresses in the Cloud
//! edition. It talks MCP itself, a small JSON-RPC client (`initialize`, `tools/list` with
//! paging, `tools/call`; a JSON or an event-stream answer; the `Mcp-Session-Id`), rather than
//! the `rmcp` crate, which owns its own HTTP client and so would bypass that door.
//!
//! # Tools
//!
//! A server's tools are read in [`Plugin::prepare`], when a run starts, and kept for
//! [`CATALOG_TTL`]; [`Plugin::tools`] answers from that copy without IO. For [`STALE_FOR`] after
//! that the copy is still good for a run to start with while it is read again behind it
//! ([`Plugin::readiness`]). It is the copy of one set of settings: an account that was edited has
//! none until it is read with the new ones. The model sees
//! `mcp__<account>__<tool>` (see [`names`]). A tool is `read_only` only when the server marks it
//! `readOnlyHint`. A server that is down costs a run its tools, never the run: the failure is
//! remembered for [`RETRY_AFTER`] so the next runs do not each wait for it.
//!
//! # Editions
//!
//! Streamable HTTP and command (stdio) are independent transports. HTTP is compiled only with
//! `mcp-http`; stdio runs a program on the gateway's machine and is compiled only with `mcp-stdio`.
//!
//! This crate does not know the tenant: the host gives a context bound to one account of one
//! tenant, and the state kept here (sessions, catalogs) is keyed by the account's id.

pub mod account;
pub mod catalog;
pub mod config;
#[cfg(feature = "mcp-http")]
mod connect;
mod edit;
pub mod error;
#[cfg(feature = "mcp-http")]
pub mod http;
pub mod names;
pub mod oauth;
pub mod rpc;
mod schema;
#[cfg(feature = "mcp-stdio")]
pub mod stdio;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountDetails, AccountEdit, AccountId, AccountRef, HostError, NewAccount,
    Permission, Plugin, PluginError, Readiness, Secret, ToolDef, ToolError,
};
#[cfg(feature = "mcp-http")]
use jian_plugin_api::{ConnectContext, ConnectFinish, ConnectStart, Started};
use serde_json::Value;

use crate::catalog::Catalog;
#[cfg(feature = "mcp-http")]
use crate::config::Auth;
use crate::config::ServerConfig;
#[cfg(any(feature = "mcp-http", feature = "mcp-stdio"))]
use crate::config::{Credentials, Transport};
use crate::error::McpError;
#[cfg(feature = "mcp-http")]
use crate::http::{Http, Session};
use crate::rpc::Rpc;

/// The id the plugin's accounts name it by.
pub const MCP_ID: &str = "mcp";

/// How long a server's tool list is trusted. A server's tools change rarely (a deploy), and a
/// list read costs a round trip on the way to every run, so five minutes is the price of a
/// change reaching the agent late. A tool the model calls that is no longer listed makes the
/// plugin read the list again at once.
pub const CATALOG_TTL: Duration = Duration::from_secs(300);

/// How long past [`CATALOG_TTL`] a run may start with the copy there is. Longer than people are
/// away between two messages; a server that changed in the night is asked before the first run.
pub const STALE_FOR: Duration = Duration::from_hours(1);

/// How long after a failed listing the next run does not try again. Without it, a server that is
/// down would make every run wait out the host's time limit for it.
pub const RETRY_AFTER: Duration = Duration::from_secs(30);

/// What the plugin keeps of one account between calls.
struct AccountState {
    #[cfg(feature = "mcp-http")]
    session: Mutex<Option<Session>>,
    /// The tools, and the settings they were read with.
    catalog: Mutex<Option<(Value, Catalog)>>,
    /// When a listing failed, with which settings, and why.
    failure: Mutex<Option<(Instant, Value, String)>>,
    /// Held by whoever lists: the runs that find the same copy old make one listing.
    listing: futures_util::lock::Mutex<()>,
    /// The account's command process, when it has started one.
    #[cfg(feature = "mcp-stdio")]
    slot: Arc<stdio::Slot>,
}

impl AccountState {
    #[cfg_attr(not(feature = "mcp-stdio"), allow(unused_variables))]
    fn new(idle: Duration) -> Self {
        Self {
            #[cfg(feature = "mcp-http")]
            session: Mutex::default(),
            catalog: Mutex::default(),
            failure: Mutex::default(),
            listing: futures_util::lock::Mutex::default(),
            #[cfg(feature = "mcp-stdio")]
            slot: Arc::new(stdio::Slot::new(idle)),
        }
    }
}

/// A listing in progress. The host gives up on a plugin that is too slow by dropping its
/// future; this is how that still counts as a failure, so the next runs do not each wait the
/// same time for a server that does not answer.
struct Attempt<'a> {
    state: &'a AccountState,
    config: &'a Value,
    answered: bool,
}

impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        if !self.answered {
            *locked(&self.state.failure) = Some((
                Instant::now(),
                self.config.clone(),
                "the MCP server did not answer in time".to_owned(),
            ));
        }
    }
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The MCP plugin. One value serves every tenant and run.
pub struct McpPlugin {
    accounts: Mutex<HashMap<AccountId, Arc<AccountState>>>,
    /// How long a command server's process may sit unused.
    idle: Duration,
    /// How long a tool list is trusted.
    ttl: Duration,
}

impl Default for McpPlugin {
    fn default() -> Self {
        Self {
            accounts: Mutex::default(),
            ttl: CATALOG_TTL,
            #[cfg(feature = "mcp-stdio")]
            idle: stdio::IDLE,
            #[cfg(not(feature = "mcp-stdio"))]
            idle: Duration::ZERO,
        }
    }
}

/// The plugins this crate has.
#[must_use]
pub fn plugins() -> Vec<Arc<dyn Plugin>> {
    vec![Arc::new(McpPlugin::default())]
}

/// What one operation needs of an account, read once.
struct Prepared {
    config: ServerConfig,
    #[cfg(any(feature = "mcp-http", feature = "mcp-stdio"))]
    credentials: Credentials,
    state: Arc<AccountState>,
    #[cfg(feature = "mcp-http")]
    bearer: Option<String>,
}

impl McpPlugin {
    /// A plugin whose command servers stop after `idle` unused, for a test that cannot wait
    /// [`stdio::IDLE`].
    #[cfg(feature = "mcp-stdio")]
    #[must_use]
    pub fn with_idle(idle: Duration) -> Self {
        Self {
            idle,
            ..Self::default()
        }
    }

    /// A plugin that trusts a tool list for `ttl`, for a test that cannot wait [`CATALOG_TTL`].
    #[must_use]
    pub fn with_ttl(ttl: Duration) -> Self {
        Self {
            ttl,
            ..Self::default()
        }
    }

    fn state(&self, id: &AccountId) -> Arc<AccountState> {
        let idle = self.idle;
        locked(&self.accounts)
            .entry(id.clone())
            .or_insert_with(|| Arc::new(AccountState::new(idle)))
            .clone()
    }

    #[cfg_attr(
        not(any(feature = "mcp-http", feature = "mcp-stdio")),
        allow(clippy::unused_async, clippy::unused_async_trait_impl)
    )]
    async fn prepared<'a>(&self, ctx: &'a AccountContext<'a>) -> Result<Prepared, McpError> {
        let config = ServerConfig::parse(&ctx.account().config)?;
        #[cfg(any(feature = "mcp-http", feature = "mcp-stdio"))]
        #[allow(unused_mut)]
        let mut credentials = match ctx.secret().await {
            Ok(secret) => Credentials::read(&secret),
            Err(PluginError::NoSecret) => Credentials::default(),
            Err(error) => return Err(error.into()),
        };
        // The vault holds the other headers; the token an account borrows is added to what is
        // read, and goes nowhere else.
        #[cfg(any(feature = "mcp-http", feature = "mcp-stdio"))]
        if let Some(token) = ctx.borrowed_token().await? {
            credentials.headers.insert(
                "Authorization".to_owned(),
                format!("Bearer {}", token.expose()),
            );
        }
        #[cfg(feature = "mcp-http")]
        // Signed in with OAuth: the token, renewed first when it has lapsed.
        #[cfg(feature = "mcp-http")]
        let bearer = if config.auth == Auth::Oauth {
            Some(oauth::bearer(ctx, &mut credentials).await?)
        } else {
            None
        };
        Ok(Prepared {
            config,
            #[cfg(any(feature = "mcp-http", feature = "mcp-stdio"))]
            credentials,
            state: self.state(&ctx.account().id),
            #[cfg(feature = "mcp-http")]
            bearer,
        })
    }

    /// Reads the server's tools now and keeps them.
    async fn refresh<'a>(&self, ctx: &'a AccountContext<'a>) -> Result<(), McpError> {
        let prepared = self.prepared(ctx).await?;
        let link = link(ctx, &prepared)?;
        let result = catalog::list(&link, &prepared.config.disabled_tools).await;
        match result {
            Ok(catalog) => {
                let config = ctx.account().config.clone();
                *locked(&prepared.state.catalog) = Some((config, catalog));
                *locked(&prepared.state.failure) = None;
                Ok(())
            }
            Err(error) => {
                let config = ctx.account().config.clone();
                *locked(&prepared.state.failure) =
                    Some((Instant::now(), config, error.to_string()));
                Err(error)
            }
        }
    }

    fn cached(&self, account: &AccountRef, tool: &str) -> Option<catalog::Entry> {
        let state = self.state(&account.id);
        locked(&state.catalog)
            .as_ref()
            .filter(|(config, _)| *config == account.config)?
            .1
            .tools
            .iter()
            .find(|entry| entry.exposed == tool)
            .cloned()
    }
}

/// The transport an operation runs over.
enum Link<'a> {
    #[cfg(feature = "mcp-http")]
    Http(Http<'a>),
    #[cfg(feature = "mcp-stdio")]
    Stdio(stdio::Command<'a>),
    #[cfg(not(any(feature = "mcp-http", feature = "mcp-stdio")))]
    Disabled(std::marker::PhantomData<&'a ()>),
}

impl Rpc for Link<'_> {
    #[cfg_attr(
        not(any(feature = "mcp-http", feature = "mcp-stdio")),
        allow(unused_variables)
    )]
    fn request<'a>(
        &'a self,
        method: &'a str,
        params: Value,
    ) -> BoxFuture<'a, Result<Value, McpError>> {
        match self {
            #[cfg(feature = "mcp-http")]
            Self::Http(http) => http.request(method, params),
            #[cfg(feature = "mcp-stdio")]
            Self::Stdio(command) => command.request(method, params),
            #[cfg(not(any(feature = "mcp-http", feature = "mcp-stdio")))]
            Self::Disabled(_) => Box::pin(async { Err(McpError::HttpUnavailable) }),
        }
    }
}

// Only a build with both transports cannot refuse one of them.
#[cfg_attr(
    all(feature = "mcp-http", feature = "mcp-stdio"),
    allow(clippy::unnecessary_wraps)
)]
#[cfg_attr(not(feature = "mcp-http"), allow(unused_variables))]
#[cfg(any(feature = "mcp-http", feature = "mcp-stdio"))]
fn link<'a>(ctx: &'a AccountContext<'a>, prepared: &'a Prepared) -> Result<Link<'a>, McpError> {
    match prepared.config.transport {
        #[cfg(feature = "mcp-http")]
        Transport::Http => Ok(Link::Http(Http {
            ctx,
            url: prepared.config.url.as_deref().unwrap_or_default(),
            credentials: &prepared.credentials,
            bearer: prepared.bearer.clone(),
            session: &prepared.state.session,
        })),
        #[cfg(not(feature = "mcp-http"))]
        Transport::Http => Err(McpError::HttpUnavailable),
        #[cfg(feature = "mcp-stdio")]
        Transport::Stdio => Ok(Link::Stdio(stdio::Command {
            slot: &prepared.state.slot,
            config: &prepared.config,
            credentials: &prepared.credentials,
        })),
        #[cfg(not(feature = "mcp-stdio"))]
        Transport::Stdio => Err(McpError::StdioUnavailable),
    }
}

#[cfg(not(any(feature = "mcp-http", feature = "mcp-stdio")))]
#[allow(clippy::unnecessary_wraps)]
fn link<'a>(_: &'a AccountContext<'a>, _: &'a Prepared) -> Result<Link<'a>, McpError> {
    Ok(Link::Disabled(std::marker::PhantomData))
}

impl Plugin for McpPlugin {
    fn id(&self) -> &'static str {
        MCP_ID
    }

    fn name(&self) -> &'static str {
        "MCP"
    }

    fn description(&self) -> &'static str {
        "Servers that give agents tools over the Model Context Protocol."
    }

    fn account_details(&self, account: &AccountRef, secret: Option<&Secret>) -> AccountDetails {
        edit::details(account, secret)
    }

    fn edit_account(
        &self,
        current: &AccountRef,
        secret: Option<&Secret>,
        _name: &str,
        settings: &Value,
    ) -> Result<AccountEdit, PluginError> {
        edit::edit(current, secret, settings)
    }

    fn kinds(&self) -> &'static [&'static str] {
        // `server` is the kind the import of the old Jian's servers wrote.
        &["server"]
    }

    fn permissions(&self) -> &'static [Permission] {
        #[cfg(feature = "mcp-http")]
        let permissions = &[
            Permission::Secret,
            Permission::SecretWrite,
            Permission::Http,
            Permission::Accounts,
        ];
        #[cfg(not(feature = "mcp-http"))]
        let permissions = &[Permission::Secret, Permission::SecretWrite];
        permissions
    }

    fn service_tools(&self) -> bool {
        true
    }

    fn new_account(&self, name: &str, settings: &Value) -> Result<NewAccount, PluginError> {
        let (config, secret) = account::from_settings(settings)
            .map_err(|why| PluginError::Host(HostError::Refused(why)))?;
        Ok(NewAccount {
            name: name.to_owned(),
            kind: "server".to_owned(),
            config,
            secret,
        })
    }

    fn tools(&self, account: &AccountRef) -> Vec<ToolDef> {
        let state = self.state(&account.id);
        let catalog = locked(&state.catalog);
        catalog
            .as_ref()
            .filter(|(config, _)| *config == account.config)
            .map(|(_, catalog)| catalog.tools.iter().map(catalog::Entry::def).collect())
            .unwrap_or_default()
    }

    fn readiness(&self, account: &AccountRef) -> Readiness {
        let state = self.state(&account.id);
        let catalog = locked(&state.catalog);
        match catalog.as_ref() {
            Some((config, catalog)) if *config == account.config => match catalog.at.elapsed() {
                age if age < self.ttl => Readiness::Ready,
                age if age < self.ttl + STALE_FOR => Readiness::Stale,
                _ => Readiness::Missing,
            },
            _ => Readiness::Missing,
        }
    }

    fn last_problem(&self, account: &AccountRef) -> Option<String> {
        let state = self.state(&account.id);
        let failure = locked(&state.failure);
        // A failure of other settings is not this account's: it was edited since.
        failure
            .as_ref()
            .filter(|(_, config, _)| *config == account.config)
            .map(|(_, _, why)| why.clone())
    }

    fn prepare<'a>(&'a self, ctx: &'a AccountContext<'a>) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            let account = ctx.account();
            if self.readiness(account) == Readiness::Ready {
                return Ok(());
            }
            let state = self.state(&account.id);
            let _listing = state.listing.lock().await;
            // Whoever held it may have read the list, or found that it cannot be.
            if self.readiness(account) == Readiness::Ready {
                return Ok(());
            }
            if let Some((at, config, why)) = locked(&state.failure).as_ref()
                && *config == account.config
                && at.elapsed() < RETRY_AFTER
            {
                return Err(why.clone());
            }
            let mut attempt = Attempt {
                state: &state,
                config: &account.config,
                answered: false,
            };
            let result = self.refresh(ctx).await.map_err(|error| error.to_string());
            attempt.answered = true;
            result
        })
    }

    #[cfg(feature = "mcp-http")]
    fn connect_start<'a>(
        &'a self,
        ctx: &'a ConnectContext<'a>,
        request: ConnectStart,
    ) -> BoxFuture<'a, Result<Started, PluginError>> {
        Box::pin(connect::start(ctx, request))
    }

    #[cfg(feature = "mcp-http")]
    fn connect_finish<'a>(
        &'a self,
        ctx: &'a ConnectContext<'a>,
        request: ConnectFinish,
    ) -> BoxFuture<'a, Result<AccountRef, PluginError>> {
        Box::pin(connect::finish(ctx, request))
    }

    fn call<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        tool: &'a str,
        input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async move {
            let mut entry = self.cached(ctx.account(), tool);
            if entry.is_none() {
                // Not listed (or the copy is gone): the server may have changed; look once.
                self.refresh(ctx).await?;
                entry = self.cached(ctx.account(), tool);
            }
            let entry = entry.ok_or_else(|| {
                ToolError::new("the MCP server does not offer this tool any more")
            })?;
            let prepared = self.prepared(ctx).await?;
            let link = link(ctx, &prepared)?;
            catalog::call(&link, &entry.original, input).await
        })
    }
}
