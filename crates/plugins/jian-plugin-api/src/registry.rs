//! The plugins a build carries, and the tools one agent gets from the accounts it reaches.

use std::sync::Arc;

use crate::account::{AccountRef, AgentId, Scope, ScopedAccount};
use crate::plugin::Plugin;
use crate::tool::ToolDef;

/// The longest tool name model providers accept.
pub const MAX_TOOL_NAME_CHARS: usize = 64;

/// The plugins linked into this build, by id.
#[derive(Clone, Default)]
pub struct PluginRegistry {
    plugins: Vec<Arc<dyn Plugin>>,
    rejected: Vec<(String, String)>,
}

/// A tool an agent has because it reaches an account: the name the model calls it by, what the
/// plugin declared, and what it takes to run it.
#[derive(Clone)]
pub struct ResolvedTool {
    /// The name the model calls it by: `{plugin}__{account}__{tool}`.
    pub name: String,
    /// What the plugin declared.
    pub def: ToolDef,
    /// The plugin that runs it.
    pub plugin: Arc<dyn Plugin>,
    /// The account it runs for.
    pub account: AccountRef,
}

impl PluginRegistry {
    /// No plugins.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a plugin. One whose id is already there is ignored: the first to claim an id keeps
    /// it, so a stored account never changes plugin because of the order of a list.
    #[must_use]
    ///
    /// A plugin whose [`actions`](Plugin::actions) contradict themselves (an action that opens a
    /// thread with an agent but is not sent to one) is not added: it is listed in
    /// [`rejected`](Self::rejected) with the reason.
    pub fn with(mut self, plugin: Arc<dyn Plugin>) -> Self {
        if self.get(plugin.id()).is_some() {
            return self;
        }
        if let Some(why) = plugin
            .actions()
            .iter()
            .find(|action| action.opens_thread && !action.needs_agent)
            .map(|action| {
                format!(
                    "the action `{}` opens a thread with an agent but is not sent to one",
                    action.id
                )
            })
        {
            self.rejected.push((plugin.id().to_owned(), why));
            return self;
        }
        self.plugins.push(plugin);
        self
    }

    /// The plugins [`with`](Self::with) refused, each with its id and why.
    #[must_use]
    pub fn rejected(&self) -> &[(String, String)] {
        &self.rejected
    }

    /// Adds several plugins.
    #[must_use]
    pub fn with_all(self, plugins: impl IntoIterator<Item = Arc<dyn Plugin>>) -> Self {
        plugins.into_iter().fold(self, Self::with)
    }

    /// One plugin by id.
    #[must_use]
    pub fn get(&self, id: &str) -> Option<&Arc<dyn Plugin>> {
        self.plugins.iter().find(|plugin| plugin.id() == id)
    }

    /// The plugins, in the order they were added.
    pub fn plugins(&self) -> impl Iterator<Item = &Arc<dyn Plugin>> {
        self.plugins.iter()
    }

    /// The tools `agent` has from `accounts`, in the order of the accounts.
    ///
    /// An account the agent does not reach ([`Scope::reaches`](crate::Scope::reaches)) gives
    /// nothing, whatever the caller put in the list: this is the check that does not trust the
    /// store's own filter. Nor do an account of a plugin this build does not carry, or of a kind
    /// the plugin does not accept. Two tools never share a name.
    ///
    /// When the agent reaches an account made for some agents ([`Scope::Agents`]) and one made for
    /// the workspace ([`Scope::Shared`]) of the same plugin whose names read the same
    /// ([`shadows`]), it gets only its own: the workspace's is left out for this agent, not
    /// renamed. Other agents still get the workspace's. Two accounts of the same level with the
    /// same name are both kept, the later as `name_2`. Which shadows which does not depend on the
    /// order of `accounts`.
    ///
    /// An account the agent switched off ([`Choice::enabled`](crate::Choice::enabled)) gives nothing and hides nothing:
    /// the workspace's account of the same name is the agent's again. Of an account that is on,
    /// only the tools its [`Choice::tools`](crate::Choice::tools) lists are given.
    #[must_use]
    pub fn resolve(&self, agent: &AgentId, accounts: &[ScopedAccount]) -> Vec<ResolvedTool> {
        let mut taken: Vec<String> = Vec::new();
        let mut resolved = Vec::new();
        for (scoped, plugin) in self.offered(agent, accounts) {
            let account = &scoped.account;
            let slug = unique_slug(&account.name, plugin.id(), &taken);
            taken.push(format!("{}__{slug}", plugin.id()));
            for def in plugin
                .tools(account)
                .into_iter()
                .filter(|def| scoped.choice.allows(def.name))
            {
                let Some(name) = available_tool_name(account, &slug, def.name, &resolved) else {
                    continue;
                };
                resolved.push(ResolvedTool {
                    name,
                    def,
                    plugin: plugin.clone(),
                    account: account.clone(),
                });
            }
        }
        resolved
    }

    /// The accounts `agent` gets something from, with their plugins, in the order of `accounts`:
    /// the ones it reaches and has on, of a plugin this build carries and a kind it accepts,
    /// less the workspace's that one of its own replaces. What [`resolve`](Self::resolve) gives
    /// tools for, so a host that gets an account ready does so for these and no other.
    #[must_use]
    pub fn offered<'a>(
        &'a self,
        agent: &AgentId,
        accounts: &'a [ScopedAccount],
    ) -> Vec<(&'a ScopedAccount, &'a Arc<dyn Plugin>)> {
        let usable: Vec<(&ScopedAccount, &Arc<dyn Plugin>)> = accounts
            .iter()
            .filter(|scoped| scoped.scope.reaches(agent) && scoped.choice.enabled)
            .filter_map(|scoped| {
                let plugin = self.get(&scoped.account.plugin)?;
                plugin
                    .kinds()
                    .contains(&scoped.account.kind.as_str())
                    .then_some((scoped, plugin))
            })
            .collect();
        let own: Vec<&AccountRef> = usable
            .iter()
            .filter(|(scoped, _)| matches!(scoped.scope, Scope::Agents(_)))
            .map(|(scoped, _)| &scoped.account)
            .collect();
        usable
            .into_iter()
            .filter(|(scoped, _)| {
                scoped.scope != Scope::Shared
                    || !own.iter().any(|mine| shadows(mine, &scoped.account))
            })
            .collect()
    }
}

/// Whether `own`, an account made for some agents, takes the place of `workspace`, one made for
/// the whole workspace, for those agents: the same plugin and names that read the same in a
/// tool name. The caller says which is which; the scopes are not looked at here.
#[must_use]
pub fn shadows(own: &AccountRef, workspace: &AccountRef) -> bool {
    own.plugin == workspace.plugin && slug(&own.name) == slug(&workspace.name)
}

/// Retain a suffix inside the provider's limit when shortening makes two tool names collide.
fn available_tool_name(
    account: &AccountRef,
    slug: &str,
    tool: &str,
    resolved: &[ResolvedTool],
) -> Option<String> {
    let plugin = &account.plugin;
    let room = MAX_TOOL_NAME_CHARS.saturating_sub(plugin.len() + tool.len() + 4);
    for n in 1..=resolved.len() + 1 {
        let suffix = if n == 1 {
            String::new()
        } else {
            format!("_{n}")
        };
        let keep = room.checked_sub(suffix.len())?;
        let prefix: String = slug.chars().take(keep).collect();
        let name = format!("{plugin}__{prefix}{suffix}__{tool}");
        match resolved.iter().find(|other| other.name == name) {
            None => return Some(name),
            Some(other) if other.account.id == account.id => return None,
            Some(_) => {}
        }
    }
    None
}

/// The account's name as it reads in a tool name, made different from the slugs of the plugin's
/// other accounts already given.
fn unique_slug(name: &str, plugin: &str, taken: &[String]) -> String {
    let base = slug(name);
    let mut candidate = base.clone();
    let mut n = 2;
    while taken.contains(&format!("{plugin}__{candidate}")) {
        candidate = format!("{base}_{n}");
        n += 1;
    }
    candidate
}

/// Lowercase ASCII letters and digits, anything else a single `_`, none at the ends; `account`
/// for a name with nothing of the kind.
fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('_') {
            out.push('_');
        }
    }
    let out = out.trim_matches('_');
    if out.is_empty() {
        "account".to_owned()
    } else {
        out.to_owned()
    }
}
