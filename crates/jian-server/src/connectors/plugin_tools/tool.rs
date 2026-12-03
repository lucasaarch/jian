//! A plugin's tool as the agent's runs call it.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_plugin_api::{
    AccountContext, AccountId, AccountRef, AgentId, Choice, Plugin, PluginRegistry, ResolvedTool,
    Scope, ScopedAccount,
};
use jian_runtime::{Family, Guarded, Tool, ToolEnv};
use jian_store::{ConnectorAccount, ConnectorScope};
use serde_json::Value;

use crate::connectors::plugin_host::ServerHost;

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

pub(super) struct PluginTool {
    pub(super) name: &'static str,
    pub(super) spec: ToolSpec,
    pub(super) tool: ResolvedTool,
    pub(super) http: reqwest::Client,
    pub(super) allow_internal: bool,
    pub(super) registry: PluginRegistry,
    pub(super) relay: crate::RelayClient,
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

    fn keywords(&self) -> &'static [&'static str] {
        self.tool.def.keywords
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
                relay: &self.relay,
                held: None,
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
