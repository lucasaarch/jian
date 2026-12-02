//! Plugins in a run: which tools an agent has from the connector accounts it reaches, resolved
//! against the registry the server was given.
//!
//! [`Plugins::tools`] is the one place that decides, for one run, `(tenant, agent) → accounts it
//! reaches → tools of the plugins this build carries`. It reads the accounts through the store's
//! `agent_connector_accounts` (an account out of the agent's scope is not in the answer) and
//! [`PluginRegistry::resolve`] checks the scope again. It is read when a run starts, so a change
//! of scope is in force from the next run.
//!
//! A tool is a [`jian_runtime::Tool`]: `read_only` is what its plugin declared, so a run that may
//! only suggest (`Tools::read_only`) loses the writing ones without this module knowing why.
//! Each call gets a [`ServerHost`](crate::ServerHost) bound to that one account: it reads that account's secret,
//! sends HTTP and writes events for the agents that reach that account, and nothing else.
//!
//! Before the tools are listed, each reached account's plugin gets to [`prepare`] (a service's tool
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
    AccountContext, AccountId, AccountRef, ActionOutcome, ActionRequest, AgentId, Choice, ItemInfo,
    ItemRef, Plugin, PluginRegistry, Readiness, ResolvedTool, Scope, ScopedAccount, ToolDef,
    ToolError,
};
use jian_runtime::{Family, Guarded, Tool, ToolEnv};
use jian_store::{ConnectorAccount, ConnectorScope, Database, TenantCtx};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::guard::spawn_catching;
use crate::machine_tool::MachineTool;
use crate::plugin_host::{HTTP_TIMEOUT, ServerHost};

#[path = "plugins/linear.rs"]
mod linear;

/// How long a run waits for one account's plugin to get ready (a service to list its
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

impl Plugins {
    /// A set of plugins: one built without `multi-tenant` may send to private
    /// addresses (a service on the same machine), one with it may not (see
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

    /// The same with what an account's plugin only reads again (a service's tools, while the
    /// list there is still good) read behind the run instead of before it, until `closing`. Without
    /// this every run waits for it. The database is not kept open by it.
    #[must_use]
    pub fn refreshing(mut self, db: &Arc<Database>, closing: CancellationToken) -> Self {
        self.behind = Some((Arc::downgrade(db), closing));
        self
    }

    /// The plugin with this id, if this build carries it.
    /// The plugins this set carries.
    #[cfg(feature = "plugin-webhooks")]
    pub(crate) fn registry(&self) -> &PluginRegistry {
        &self.registry
    }

    pub(crate) fn plugin(&self, id: &str) -> Option<&Arc<dyn Plugin>> {
        self.registry.get(id)
    }

    /// Whether the plugin reads an account's tools from its service, so a person may choose which
    /// of them an agent gets. `false` for a plugin this set does not carry.
    pub(crate) fn serves_tools(&self, plugin: &str) -> bool {
        self.plugin(plugin)
            .is_some_and(|plugin| plugin.service_tools())
    }

    /// Whether the plugin wants the names of its accounts to be unique. `false` for one this
    /// set does not carry.
    pub(crate) fn unique_names(&self, plugin: &str) -> bool {
        self.plugin(plugin)
            .is_some_and(|plugin| plugin.unique_account_names())
    }

    /// The client plugins send through, and whether it may reach private addresses.
    pub(crate) fn outbound(&self) -> (&reqwest::Client, bool) {
        (&self.http, self.allow_internal)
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
            .filter(|tool| !tool.def.machine)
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
                    registry: self.registry.clone(),
                    tool,
                }) as Arc<dyn Tool>
            })
            .collect();
        tools.extend(self.machine_tools(&me, &scoped));
        tools
    }

    /// The tools that run on the run's machine, which a plugin's own tool never reaches: one for
    /// each such tool a plugin declares, serving every account of that plugin the agent reaches.
    fn machine_tools(&self, agent: &AgentId, accounts: &[ScopedAccount]) -> Vec<Arc<dyn Tool>> {
        let mut found: Vec<(Arc<dyn Plugin>, ToolDef, Vec<AccountRef>)> = Vec::new();
        for (scoped, plugin) in self.registry.offered(agent, accounts) {
            let account = &scoped.account;
            for def in plugin
                .tools(account)
                .into_iter()
                .filter(|def| def.machine && scoped.choice.allows(def.name))
            {
                match found
                    .iter_mut()
                    .find(|(p, d, _)| p.id() == plugin.id() && d.name == def.name)
                {
                    Some((_, _, list)) => list.push(account.clone()),
                    None => found.push((Arc::clone(plugin), def, vec![account.clone()])),
                }
            }
        }
        found
            .into_iter()
            .map(|(plugin, def, list)| {
                Arc::new(MachineTool::new(
                    plugin,
                    &def,
                    list,
                    (self.http.clone(), self.allow_internal),
                    self.registry.clone(),
                )) as Arc<dyn Tool>
            })
            .collect()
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
            registry: &self.registry,
        };
        let context = AccountContext::new(&host, account, plugin.permissions());
        tokio::time::timeout(PREPARE_TIMEOUT, plugin.prepare(&context))
            .await
            .unwrap_or_else(|_| Err("the service did not answer in time".to_owned()))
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

    /// What an item is called, from the plugin of `account`: the check made before a thread is
    /// started about it.
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it.
    pub(crate) async fn item(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        request: ItemRef,
    ) -> Result<ItemInfo, String> {
        let account = scoped(account).account;
        let plugin = self.plugin_of(&account)?;
        let host = self.host(db, ctx, plugin, &account.id);
        let context = AccountContext::new(&host, &account, plugin.permissions());
        tokio::time::timeout(PREPARE_TIMEOUT, plugin.item(&context, request))
            .await
            .unwrap_or_else(|_| Err(ToolError::new("the service did not answer in time")))
            .map_err(|error| error.0)
    }

    /// Runs an action of the plugin of `account` (send something about an item to an agent).
    ///
    /// # Errors
    ///
    /// A sentence for a person, with no secret in it.
    pub(crate) async fn run_action(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        account: &ConnectorAccount,
        request: ActionRequest,
    ) -> Result<ActionOutcome, String> {
        let account = scoped(account).account;
        let plugin = self.plugin_of(&account)?;
        let host = self.host(db, ctx, plugin, &account.id);
        let context = AccountContext::new(&host, &account, plugin.permissions());
        tokio::time::timeout(PREPARE_TIMEOUT, plugin.run_action(&context, request))
            .await
            .unwrap_or_else(|_| Err(ToolError::new("the service did not answer in time")))
            .map_err(|error| error.0)
    }

    fn plugin_of(&self, account: &AccountRef) -> Result<&Arc<dyn Plugin>, String> {
        self.registry
            .get(&account.plugin)
            .filter(|plugin| plugin.kinds().contains(&account.kind.as_str()))
            .ok_or_else(|| "no plugin of this build runs this kind of account".to_owned())
    }

    fn host<'a>(
        &'a self,
        db: &'a Database,
        ctx: &'a TenantCtx,
        plugin: &'a Arc<dyn Plugin>,
        account: &'a AccountId,
    ) -> ServerHost<'a> {
        ServerHost {
            db,
            ctx,
            plugin: plugin.id(),
            account,
            http: &self.http,
            allow_internal: self.allow_internal,
            registry: &self.registry,
        }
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
pub(crate) fn interned(name: &str) -> &'static str {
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
    registry: PluginRegistry,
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
                registry: &self.registry,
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
