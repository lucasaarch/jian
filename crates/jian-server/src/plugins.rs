//! Plugins in a run: which tools an agent has from the connector accounts it reaches, and the
//! host those tools run against.
//!
//! [`Plugins::tools`] is the one place that decides, for one run, `(tenant, agent) → accounts it
//! reaches → tools of the plugins this build carries`. It reads the accounts through the store's
//! `agent_connector_accounts` (an account out of the agent's scope is not in the answer) and
//! [`PluginRegistry::resolve`] checks the scope again. It is read when a run starts, so a change
//! of scope is in force from the next run.
//!
//! A tool is a [`jian_runtime::Tool`]: `read_only` is what its plugin declared, so a run that may
//! only suggest (`Tools::read_only`) loses the writing ones without this module knowing why.
//! Each call gets a [`ServerHost`] bound to that one account: it reads that account's secret,
//! sends HTTP and writes events for the agents that reach that account, and nothing else.
//!
//! Before the tools are listed, each reached account's plugin gets to [`prepare`] (an MCP server's
//! catalog is read there), in parallel and within [`PREPARE_TIMEOUT`]; one that fails or is slow
//! costs the run that account's tools, never the run. One that has what it needs and would only
//! read it again does that behind the run ([`Plugins::refreshing`]).
//!
//! [`prepare`]: jian_plugin_api::Plugin::prepare

use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use futures_util::future::{BoxFuture, join_all};
use jian_llm::ToolSpec;
use jian_plugin_api::{
    AccountContext, AccountId, AccountRef, AgentEvent, AgentId, Choice, HostError, HttpRequest,
    HttpResponse, Plugin, PluginHost, PluginRegistry, Readiness, ResolvedTool, Scope,
    ScopedAccount, Secret, SecretChange,
};
use jian_runtime::{Family, Guarded, Tool, ToolEnv, system_now_ms};
use jian_store::secrets::RefreshError;
use jian_store::{
    ConnectorAccount, ConnectorAccountId, ConnectorScope, Database, NewEvent, TenantCtx,
    connector_secret_owner,
};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::guard::spawn_catching;

mod linear;

/// The most an answer to a plugin's request may hold; the rest is cut.
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
/// How long a plugin's request may take, whole.
const HTTP_TIMEOUT: Duration = Duration::from_secs(60);
/// How long a run waits for one account's plugin to get ready (an MCP server to list its
/// tools). A server slower than this is treated as down for the run; its tools are still there
/// once a later run finds a fresh list.
pub const PREPARE_TIMEOUT: Duration = Duration::from_secs(15);

/// The plugins this build carries, and the one HTTP client they send through.
#[derive(Clone)]
pub struct Plugins {
    registry: PluginRegistry,
    http: reqwest::Client,
    allow_internal: bool,
    /// What reads again behind a run reads with, and what ends it.
    behind: Option<(Weak<Database>, CancellationToken)>,
}

/// The plugins of this build. Real ones are added here, each behind the capability it needs:
/// `#[cfg(feature = "local-process")]` for one that may only run where the gateway's machine is
/// the owner's. MCP is in every build; its command transport is the part that needs
/// `local-process`, decided inside the crate by the same feature.
#[must_use]
pub fn builtin_plugins() -> PluginRegistry {
    PluginRegistry::new()
        .with_all(jian_plugin_mcp::plugins())
        .with_all(jian_plugin_github::plugins())
        .with_all(jian_plugin_linear::plugins())
}

impl Plugins {
    /// A set of plugins for this build: one without `multi-tenant` may send to private
    /// addresses (an MCP server on the same machine), one with it may not (see
    /// [`crate::outbound`]).
    #[must_use]
    pub fn new(registry: PluginRegistry) -> Self {
        Self::in_edition(registry, !cfg!(feature = "multi-tenant"))
    }

    /// The same, with the choice of reaching private addresses made by the caller, so one build
    /// can be tried as both editions.
    #[must_use]
    pub fn in_edition(registry: PluginRegistry, allow_internal: bool) -> Self {
        Self {
            registry,
            http: crate::outbound::client(allow_internal, HTTP_TIMEOUT),
            allow_internal,
            behind: None,
        }
    }

    /// The same with what an account's plugin only reads again (an MCP server's tools, while the
    /// list there is still good) read behind the run instead of before it, until `closing`. Without
    /// this every run waits for it. The database is not kept open by it.
    #[must_use]
    pub fn refreshing(mut self, db: &Arc<Database>, closing: CancellationToken) -> Self {
        self.behind = Some((Arc::downgrade(db), closing));
        self
    }

    /// The tools `agent` has in a run that starts now, from the accounts it reaches. A failure
    /// to read them gives the run no plugin tools, never more.
    pub async fn tools(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        agent: &jian_store::AgentId,
    ) -> Vec<Arc<dyn Tool>> {
        let accounts = match db.agent_connector_accounts(ctx, agent).await {
            Ok(accounts) => accounts,
            Err(error) => {
                tracing::warn!(%error, "could not read a run's connector accounts; giving it none");
                return Vec::new();
            }
        };
        // Without the choices the run would get what the agent switched off: it gets nothing.
        let choices = match db.agent_connector_choices(ctx, agent).await {
            Ok(choices) => choices,
            Err(error) => {
                tracing::warn!(%error, "could not read a run's connector choices; giving it none");
                return Vec::new();
            }
        };
        let scoped: Vec<ScopedAccount> = accounts
            .iter()
            .map(|account| {
                let mut item = scoped(account);
                if let Some(choice) = choices.iter().find(|c| c.account == account.id) {
                    item.choice = Choice {
                        enabled: choice.enabled,
                        tools: choice.tools.clone(),
                    };
                }
                item
            })
            .collect();
        let me = AgentId::new(agent.as_str());
        self.prepare(db, ctx, &me, &scoped).await;
        let mut tools: Vec<Arc<dyn Tool>> = self
            .registry
            .resolve(&me, &scoped)
            .into_iter()
            .map(|tool| {
                Arc::new(PluginTool {
                    spec: ToolSpec {
                        name: tool.name.clone(),
                        description: tool.def.description.clone(),
                        input_schema: tool.def.input_schema.clone(),
                        cache: false,
                    },
                    name: interned(&tool.name),
                    http: self.http.clone(),
                    allow_internal: self.allow_internal,
                    tool,
                }) as Arc<dyn Tool>
            })
            .collect();
        // Git is not a tool of the plugin: it runs on the run's machine, which a plugin's tool
        // never reaches. One tool serves every installation the agent reaches.
        let installations: Vec<AccountRef> = self
            .registry
            .offered(&me, &scoped)
            .into_iter()
            .filter(|(s, _)| {
                s.account.plugin == jian_plugin_github::GITHUB_ID
                    && s.account.kind == jian_plugin_github::KIND_INSTALLATION
            })
            .map(|(s, _)| s.account.clone())
            .collect();
        if !installations.is_empty()
            && let Some(plugin) = self.registry.get(jian_plugin_github::GITHUB_ID)
        {
            tools.push(Arc::new(crate::github_git::GitTool::new(
                Arc::clone(plugin),
                installations,
                self.http.clone(),
                self.allow_internal,
            )));
        }
        tools
    }

    /// Lets each plugin get ready for the accounts `agent` reaches, all at once.
    async fn prepare(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        agent: &AgentId,
        accounts: &[ScopedAccount],
    ) {
        // Only what the agent will get: a server it switched off is not contacted for it.
        let offered = self.registry.offered(agent, accounts);
        let jobs = offered.into_iter().filter_map(|(scoped, plugin)| {
            let account = &scoped.account;
            match (plugin.readiness(account), &self.behind) {
                (Readiness::Ready, _) => None,
                (Readiness::Stale, Some((db, closing))) => {
                    self.prepare_behind(db.clone(), closing.clone(), ctx, plugin, account);
                    None
                }
                (Readiness::Stale | Readiness::Missing, _) => Some(async move {
                    if let Err(why) = self.prepare_one(db, ctx, plugin, account).await {
                        tracing::warn!(plugin = plugin.id(), %why, "a connector account is not ready; its tools are left out");
                    }
                }),
            }
        });
        join_all(jobs).await;
    }

    /// [`prepare_one`](Self::prepare_one) in a task of its own, which the closing of the gateway
    /// ends: it holds the database, and the gateway waits for whoever does.
    fn prepare_behind(
        &self,
        db: Weak<Database>,
        closing: CancellationToken,
        ctx: &TenantCtx,
        plugin: &Arc<dyn Plugin>,
        account: &AccountRef,
    ) {
        let (plugins, ctx) = (self.clone(), ctx.clone());
        let (plugin, account) = (plugin.clone(), account.clone());
        spawn_catching(ctx.id().clone(), "connector account", async move {
            let Some(db) = db.upgrade() else { return };
            let ready = closing
                .run_until_cancelled(plugins.prepare_one(&db, &ctx, &plugin, &account))
                .await;
            if let Some(Err(why)) = ready {
                tracing::warn!(plugin = plugin.id(), %why, "a connector account could not be read again; what there is stays");
            }
        });
    }

    async fn prepare_one(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        plugin: &Arc<dyn Plugin>,
        account: &AccountRef,
    ) -> Result<(), String> {
        let host = ServerHost {
            db,
            ctx,
            plugin: plugin.id(),
            account: &account.id,
            http: &self.http,
            allow_internal: self.allow_internal,
        };
        let context = AccountContext::new(&host, account, plugin.permissions());
        tokio::time::timeout(PREPARE_TIMEOUT, plugin.prepare(&context))
            .await
            .unwrap_or_else(|_| Err("the server did not answer in time".to_owned()))
    }

    /// Tries one account the way a run would, and says why it does not work: the check made when
    /// an account is added, so a wrong address or key is told to the person who typed it.
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it.
    pub async fn probe(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
    ) -> Result<(), String> {
        let scoped = scoped(account);
        let plugin = self
            .registry
            .get(&account.plugin)
            .filter(|plugin| plugin.kinds().contains(&account.kind.as_str()))
            .ok_or_else(|| "no plugin of this build runs this kind of account".to_owned())?;
        self.prepare_one(db, ctx, plugin, &scoped.account).await
    }

    /// The tools `account` offers, by the plugin's own names with what the model reads of each:
    /// what a person picks from when choosing the ones an agent gets. Empty for an account whose
    /// plugin is not in this build or whose list has not been read ([`probe`](Self::probe) reads
    /// it).
    #[must_use]
    pub fn account_tools(&self, account: &ConnectorAccount) -> Vec<(String, String)> {
        let account = scoped(account).account;
        self.registry
            .get(&account.plugin)
            .map(|plugin| {
                plugin
                    .tools(&account)
                    .into_iter()
                    .map(|def| (def.name.to_owned(), def.description))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// What is known of an account without asking its service: whether its plugin has what it
    /// needs ([`Readiness`]), how many tools that is, and why the last attempt failed.
    #[must_use]
    pub fn account_state(&self, account: &ConnectorAccount) -> (Readiness, usize, Option<String>) {
        let account = scoped(account).account;
        match self.registry.get(&account.plugin) {
            Some(plugin) => (
                plugin.readiness(&account),
                plugin.tools(&account).len(),
                plugin.last_problem(&account),
            ),
            None => (Readiness::Missing, 0, None),
        }
    }

    /// The tools a plugin gives an account of `kind`, as the plugin declares them. Empty for a
    /// plugin this build does not carry.
    #[must_use]
    pub fn plugin_tools(&self, plugin: &str, kind: &str) -> Vec<jian_plugin_api::ToolDef> {
        let account = AccountRef {
            id: AccountId::new("catalog"),
            plugin: plugin.to_owned(),
            kind: kind.to_owned(),
            name: String::new(),
            config: serde_json::Value::Null,
        };
        self.registry
            .get(plugin)
            .map(|plugin| plugin.tools(&account))
            .unwrap_or_default()
    }

    /// Starts the OAuth login of an MCP account and returns the address to send the person to.
    /// `redirect_uri` is where the authorization server sends them back, with a code.
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it.
    #[cfg(feature = "mcp-http")]
    pub async fn login_start(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        redirect_uri: &str,
    ) -> Result<String, String> {
        let account = scoped(account).account;
        let (host, doors) = self.mcp_host(db, ctx, &account.id)?;
        let context = AccountContext::new(&host, &account, doors);
        tokio::time::timeout(
            PREPARE_TIMEOUT,
            jian_plugin_mcp::oauth::start(&context, redirect_uri),
        )
        .await
        .unwrap_or_else(|_| Err("the server did not answer in time".to_owned()))
    }

    /// Finishes the login with what the authorization server sent back.
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it.
    #[cfg(feature = "mcp-http")]
    pub async fn login_finish(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        code: &str,
        state: &str,
    ) -> Result<(), String> {
        let account = scoped(account).account;
        let (host, doors) = self.mcp_host(db, ctx, &account.id)?;
        let context = AccountContext::new(&host, &account, doors);
        tokio::time::timeout(
            PREPARE_TIMEOUT,
            jian_plugin_mcp::oauth::finish(&context, code, state),
        )
        .await
        .unwrap_or_else(|_| Err("the server did not answer in time".to_owned()))
    }

    /// One request the gateway itself makes for a plugin flow that has no account yet (an App
    /// manifest's code turned into credentials), through the same client and the same address
    /// rules as a plugin's own.
    pub async fn fetch(&self, request: HttpRequest) -> Result<HttpResponse, HostError> {
        send(&self.http, request, self.allow_internal).await
    }

    /// Writes `event` for the agents that reach `account`, as the plugin itself would from a
    /// tool: the kind is prefixed with the plugin's id and the key makes it count once per agent.
    /// With `only`, for that agent alone, and only when it reaches the account. Answers how many
    /// agents it was written for.
    pub async fn emit(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        only: Option<&jian_store::AgentId>,
        event: AgentEvent,
    ) -> Result<usize, HostError> {
        deliver(db, ctx, &account.plugin, &account.id, (only, None), event).await
    }

    /// Writes `event` for `agent` in `thread`, as [`Self::emit`] does for an inbox: the agent
    /// wakes in that thread. Answers how many agents it was written for (none when `agent` does
    /// not reach the account).
    pub async fn emit_in_thread(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        (agent, thread): (&jian_store::AgentId, &jian_store::ThreadId),
        event: AgentEvent,
    ) -> Result<usize, HostError> {
        let target = (Some(agent), Some(thread));
        deliver(db, ctx, &account.plugin, &account.id, target, event).await
    }

    /// The head commit of an open pull request, read through a GitHub installation: what a
    /// review asked by hand is of.
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it.
    pub async fn github_head(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        repo: &str,
        number: u64,
    ) -> Result<String, String> {
        let account = scoped(account).account;
        let host = self.github_host(db, ctx, &account.id);
        let context = AccountContext::new(&host, &account, jian_plugin_github::permissions());
        tokio::time::timeout(
            PREPARE_TIMEOUT,
            jian_plugin_github::review::head(&context, repo, number),
        )
        .await
        .unwrap_or_else(|_| {
            Err(jian_plugin_github::error::GithubError::Transport(
                "GitHub did not answer in time".to_owned(),
            ))
        })
        .map_err(|e| e.to_string())
    }

    /// The App behind a GitHub account, read from GitHub now.
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it.
    #[cfg(feature = "github-app")]
    pub async fn github_app(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
    ) -> Result<jian_plugin_github::app::AppInfo, String> {
        let account = scoped(account).account;
        let host = self.github_host(db, ctx, &account.id);
        let context = AccountContext::new(&host, &account, jian_plugin_github::permissions());
        tokio::time::timeout(PREPARE_TIMEOUT, jian_plugin_github::app::read(&context))
            .await
            .unwrap_or_else(|_| {
                Err(jian_plugin_github::error::GithubError::Transport(
                    "GitHub did not answer in time".to_owned(),
                ))
            })
            .map_err(|e| e.to_string())
    }

    /// Points the App's webhook at `url`, signed with `secret`.
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it.
    #[cfg(feature = "github-app")]
    pub async fn github_set_webhook(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        url: &str,
        secret: &str,
    ) -> Result<(), String> {
        let account = scoped(account).account;
        let host = self.github_host(db, ctx, &account.id);
        let context = AccountContext::new(&host, &account, jian_plugin_github::permissions());
        tokio::time::timeout(
            PREPARE_TIMEOUT,
            jian_plugin_github::app::set_webhook(&context, url, secret),
        )
        .await
        .unwrap_or_else(|_| {
            Err(jian_plugin_github::error::GithubError::Transport(
                "GitHub did not answer in time".to_owned(),
            ))
        })
        .map_err(|e| e.to_string())
    }

    /// Who an installation of the App is on.
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it.
    #[cfg(feature = "github-app")]
    pub async fn github_installation_login(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        installation: u64,
    ) -> Result<String, String> {
        let account = scoped(account).account;
        let host = self.github_host(db, ctx, &account.id);
        let context = AccountContext::new(&host, &account, jian_plugin_github::permissions());
        tokio::time::timeout(
            PREPARE_TIMEOUT,
            jian_plugin_github::app::installation_login(&context, installation),
        )
        .await
        .unwrap_or_else(|_| {
            Err(jian_plugin_github::error::GithubError::Transport(
                "GitHub did not answer in time".to_owned(),
            ))
        })
        .map_err(|e| e.to_string())
    }

    fn github_host<'a>(
        &'a self,
        db: &'a Database,
        ctx: &'a TenantCtx,
        account: &'a AccountId,
    ) -> ServerHost<'a> {
        ServerHost {
            db,
            ctx,
            plugin: jian_plugin_github::GITHUB_ID,
            account,
            http: &self.http,
            allow_internal: self.allow_internal,
        }
    }

    #[cfg(feature = "mcp-http")]
    fn mcp_host<'a>(
        &'a self,
        db: &'a Database,
        ctx: &'a TenantCtx,
        account: &'a AccountId,
    ) -> Result<(ServerHost<'a>, &'static [jian_plugin_api::Permission]), String> {
        let plugin = self
            .registry
            .get(jian_plugin_mcp::MCP_ID)
            .ok_or_else(|| "no plugin of this build runs MCP servers".to_owned())?;
        let host = ServerHost {
            db,
            ctx,
            plugin: jian_plugin_mcp::MCP_ID,
            account,
            http: &self.http,
            allow_internal: self.allow_internal,
        };
        Ok((host, plugin.permissions()))
    }
}

pub(crate) fn scoped(account: &ConnectorAccount) -> ScopedAccount {
    ScopedAccount {
        account: AccountRef {
            id: AccountId::new(account.id.as_str()),
            plugin: account.plugin.clone(),
            kind: account.kind.clone(),
            name: account.name.clone(),
            config: account.config.clone(),
        },
        scope: match &account.scope {
            ConnectorScope::Shared => Scope::Shared,
            ConnectorScope::Agents(list) => {
                Scope::Agents(list.iter().map(|a| AgentId::new(a.as_str())).collect())
            }
        },
        choice: Choice::default(),
    }
}

/// A tool name as a `&'static str`, which [`Tool::name`] returns. Each distinct name is leaked
/// once, so what is held is bounded by the accounts and tools there are, not by the runs.
fn interned(name: &str) -> &'static str {
    static NAMES: OnceLock<Mutex<HashSet<&'static str>>> = OnceLock::new();
    let mut names = NAMES
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(known) = names.get(name) {
        return known;
    }
    let leaked: &'static str = Box::leak(name.to_owned().into_boxed_str());
    names.insert(leaked);
    leaked
}

struct PluginTool {
    name: &'static str,
    spec: ToolSpec,
    tool: ResolvedTool,
    http: reqwest::Client,
    allow_internal: bool,
}

impl Tool for PluginTool {
    fn name(&self) -> &'static str {
        self.name
    }

    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn family(&self) -> Family {
        // `plugin__account__tool`, whose last part may hold a `__` of its own.
        let label: Vec<&str> = self.name.splitn(3, "__").take(2).collect();
        Family::Account(label.join(" "))
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn read_only(&self) -> bool {
        self.tool.def.read_only
    }

    fn guarded(&self) -> Guarded {
        Guarded::Service
    }

    fn composable(&self) -> bool {
        true
    }

    fn parallel(&self) -> bool {
        self.tool.def.read_only
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let host = ServerHost {
                db: env.db,
                ctx: env.ctx,
                plugin: self.tool.plugin.id(),
                account: &self.tool.account.id,
                http: &self.http,
                allow_internal: self.allow_internal,
            };
            let plugin: &dyn Plugin = self.tool.plugin.as_ref();
            let context = AccountContext::new(&host, &self.tool.account, plugin.permissions());
            plugin
                .call(&context, self.tool.def.name, input)
                .await
                .map_err(|error| error.0)
        })
    }
}

/// What a plugin may ask of the gateway during one call. Bound to one account: asking for
/// another's secret, or to write an event for another's agents, is refused.
pub struct ServerHost<'a> {
    pub(crate) db: &'a Database,
    pub(crate) ctx: &'a TenantCtx,
    pub(crate) plugin: &'a str,
    pub(crate) account: &'a AccountId,
    pub(crate) http: &'a reqwest::Client,
    pub(crate) allow_internal: bool,
}

fn failed(error: impl std::fmt::Display) -> HostError {
    HostError::Failed(error.to_string())
}

impl ServerHost<'_> {
    /// The GitHub token an MCP server of the official GitHub server is called with, when the
    /// account says (`borrowFrom`) which installation it borrows it from. It is asked for at each
    /// use, so a renewed token is the one sent, and it is never stored in the MCP account.
    async fn borrowed_token(&self, id: &ConnectorAccountId) -> Result<Option<String>, HostError> {
        let own = self
            .db
            .plugin_connector_accounts(self.ctx, jian_plugin_mcp::MCP_ID)
            .await
            .map_err(failed)?;
        let Some(from) = own
            .iter()
            .find(|a| &a.id == id)
            .and_then(|a| a.config["borrowFrom"].as_str().map(str::to_owned))
        else {
            return Ok(None);
        };
        let installations = self
            .db
            .plugin_connector_accounts(self.ctx, jian_plugin_github::GITHUB_ID)
            .await
            .map_err(failed)?;
        let installation = installations
            .iter()
            .find(|a| a.id.as_str() == from && a.kind == jian_plugin_github::KIND_INSTALLATION)
            .ok_or_else(|| failed("the GitHub installation this server borrows from is gone"))?;
        let reference = scoped(installation).account;
        let config =
            jian_plugin_github::config::Config::parse(&reference.config).map_err(failed)?;
        let host = ServerHost {
            db: self.db,
            ctx: self.ctx,
            plugin: jian_plugin_github::GITHUB_ID,
            account: &reference.id,
            http: self.http,
            allow_internal: self.allow_internal,
        };
        let context = AccountContext::new(&host, &reference, jian_plugin_github::permissions());
        let token = jian_plugin_github::token::bearer(&context, &config, None)
            .await
            .map_err(failed)?;
        Ok(Some(token.expose().to_owned()))
    }

    fn own(&self, account: &AccountId) -> Result<ConnectorAccountId, HostError> {
        if account == self.account {
            Ok(ConnectorAccountId::new(account.as_str()))
        } else {
            Err(HostError::Refused(
                "this run does not reach that account".to_owned(),
            ))
        }
    }
}

impl PluginHost for ServerHost<'_> {
    fn secret<'a>(
        &'a self,
        account: &'a AccountId,
    ) -> BoxFuture<'a, Result<Option<Secret>, HostError>> {
        Box::pin(async move {
            let id = self.own(account)?;
            let secret = self
                .db
                .connector_account_secret(self.ctx, &id)
                .await
                .map_err(|_| failed("the vault could not be read"))?;
            if self.plugin == jian_plugin_mcp::MCP_ID
                && let Some(token) = self.borrowed_token(&id).await?
            {
                // The vault holds the other headers; the token is added to what the plugin
                // reads, and goes nowhere else.
                let mut document: Value = secret
                    .as_ref()
                    .and_then(|s| serde_json::from_str(s.expose()).ok())
                    .unwrap_or_else(|| serde_json::json!({}));
                document["headers"]["Authorization"] = Value::String(format!("Bearer {token}"));
                return Ok(Some(Secret::new(document.to_string())));
            }
            Ok(secret.map(|s| Secret::new(s.expose())))
        })
    }

    fn update_secret<'a>(
        &'a self,
        account: &'a AccountId,
        change: SecretChange<'a>,
    ) -> BoxFuture<'a, Result<bool, HostError>> {
        Box::pin(async move {
            let id = self.own(account)?;
            self.db
                .vault()
                .refresh(
                    self.ctx,
                    &connector_secret_owner(&id),
                    |current| async move {
                        change(Secret::new(current.expose()))
                            .await
                            .map(|next| jian_store::secrets::Secret::new(next.expose()))
                    },
                )
                .await
                .map_err(|error| match error {
                    RefreshError::Transform(message) => HostError::Failed(message),
                    RefreshError::Store(_) => failed("the vault could not be updated"),
                })
        })
    }

    fn http(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>> {
        Box::pin(async move { send(self.http, request, self.allow_internal).await })
    }

    fn emit<'a>(
        &'a self,
        account: &'a AccountId,
        event: AgentEvent,
    ) -> BoxFuture<'a, Result<(), HostError>> {
        Box::pin(async move {
            let id = self.own(account)?;
            deliver(self.db, self.ctx, self.plugin, &id, (None, None), event)
                .await
                .map(drop)
        })
    }
}

/// Writes a plugin's event into the inbox of the agents that reach `account` (or of `only`, when
/// it is one of them), kind prefixed with the plugin's id.
async fn deliver(
    db: &Database,
    ctx: &TenantCtx,
    plugin: &str,
    account: &ConnectorAccountId,
    (only, thread): (Option<&jian_store::AgentId>, Option<&jian_store::ThreadId>),
    event: AgentEvent,
) -> Result<usize, HostError> {
    let agents = db
        .connector_account_agents(ctx, account)
        .await
        .map_err(failed)?;
    let kind = format!("plugin.{plugin}.{}", event.kind);
    let mut written = 0;
    for agent in agents
        .iter()
        .filter(|agent| only.is_none_or(|one| one == *agent))
    {
        db.add_event(
            ctx,
            agent,
            NewEvent {
                kind: kind.clone(),
                thread: thread.cloned(),
                payload: event.payload.clone(),
                available_ms: system_now_ms(),
                key: event.key.clone(),
            },
        )
        .await
        .map_err(failed)?;
        written += 1;
    }
    Ok(written)
}

/// Sends a plugin's request: `http` and `https` only, and an answer cut at
/// [`MAX_RESPONSE_BYTES`]. The error never carries the request's headers or address query.
/// Without `allow_internal` an address written as a private IP is refused here; a name is
/// refused by the client's resolver (see [`crate::outbound`]).
async fn send(
    client: &reqwest::Client,
    request: HttpRequest,
    allow_internal: bool,
) -> Result<HttpResponse, HostError> {
    let url = url::Url::parse(&request.url)
        .map_err(|_| HostError::Refused("the address is not a URL".to_owned()))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(HostError::Refused(
            "only http and https addresses are allowed".to_owned(),
        ));
    }
    if !allow_internal {
        crate::outbound::check_literal(&url)?;
    }
    let method = reqwest::Method::from_bytes(request.method.as_bytes())
        .map_err(|_| HostError::Refused("the method is not an HTTP method".to_owned()))?;
    let mut builder = client.request(method, url);
    for (name, value) in &request.headers {
        builder = builder.header(name, value);
    }
    if let Some(body) = request.body {
        builder = builder.body(body);
    }
    let mut response = builder
        .send()
        .await
        .map_err(|error| failed(describe(error)))?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| Some((name.to_string(), value.to_str().ok()?.to_owned())))
        .collect();
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| failed(describe(error)))?
    {
        let room = MAX_RESPONSE_BYTES - body.len();
        body.extend_from_slice(&chunk[..chunk.len().min(room)]);
        if body.len() >= MAX_RESPONSE_BYTES {
            break;
        }
    }
    Ok(HttpResponse {
        status,
        headers,
        body,
    })
}

/// What went wrong with a request, with its causes (a DNS answer, a refused connection) and no
/// address: a request error carries the URL, and a URL may carry a token in its query.
fn describe(error: reqwest::Error) -> String {
    let error = error.without_url();
    let mut text = error.to_string();
    let mut cause = std::error::Error::source(&error);
    while let Some(next) = cause {
        text.push_str(": ");
        text.push_str(&next.to_string());
        cause = next.source();
    }
    text
}
