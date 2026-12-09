//! The trait a plugin implements.

use futures_util::future::BoxFuture;
use serde_json::Value;

use crate::account::{AccountRef, AgentId};
use crate::connect::{
    ConnectContext, ConnectField, ConnectFinish, ConnectMode, ConnectStart, NewAccount, Started,
};
use crate::error::{PluginError, ToolError};
use crate::host::AccountContext;
use crate::host::ItemRef;
use crate::item::{ActionDef, ActionOutcome, ActionRequest, ItemInfo};
use crate::machine::MachineCommand;
use crate::route::{RouteDef, WebhookRequest};
use crate::secret::Secret;
use crate::tool::ToolDef;

/// What a plugin may ask of Jian. A plugin lists the ones it needs in
/// [`Plugin::permissions`]; [`AccountContext`] refuses the others.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Permission {
    /// Read the secret of the account it runs for (and no other).
    Secret,
    /// Replace the secret of the account it runs for (a refreshed token).
    SecretWrite,
    /// Make outbound HTTP requests.
    Http,
    /// Open a TLS-protected connection to Apple's fixed iCloud Mail endpoints.
    AppleMail,
    /// Put an event in the box of the agents that reach the account.
    Events,
    /// Create accounts while connecting.
    Accounts,
    /// Take one-time claims, so work happens once however often the service repeats itself.
    Claims,
    /// Call the Jian relay for the plugin's own provider (a sign-in, a token). The host adds the
    /// relay key; the plugin never sees it.
    Relay,
}

/// How far an account is ready for a run: what [`Plugin::prepare`] would still do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Readiness {
    /// Nothing.
    Ready,
    /// It would read again what is there and can be used as it is.
    Stale,
    /// The account's tools are not there without it.
    Missing,
}

/// What a plugin makes of a change to an account's settings: the settings to keep, and the agents
/// they name, which the host checks exist and reach the account.
#[derive(Clone, Debug, PartialEq)]
pub struct AccountSettings {
    /// The account's whole config after the change; a JSON object. Never a secret.
    pub config: Value,
    /// The agents the new settings refer to. The host refuses the change when one is not an
    /// agent of the workspace or is not reached by the account.
    pub agents: Vec<AgentId>,
}

/// What a plugin shows of an account in its settings screen: nothing secret, and nothing the host
/// reads.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AccountDetails {
    /// How the account is reached, as the plugin's own screen reads it (names of the credentials
    /// it holds, never their values). The host passes it on untouched.
    pub shown: Value,
    /// The account is waiting for its person to sign in, so it cannot be tried yet.
    pub needs_sign_in: bool,
    /// Why the settings cannot be used at all, in words for the person.
    pub broken: Option<String>,
}

/// An account as its person changed it: the plugin's whole settings and secret after the change.
#[derive(Debug)]
pub struct AccountEdit {
    /// The account's whole config after the change; a JSON object. Never a secret.
    pub config: Value,
    /// The account's whole secret after the change; `None` removes it.
    pub secret: Option<Secret>,
    /// The host tries the account with the change and puts the old one back when it fails. `false`
    /// for one that cannot be tried until its person signs in.
    pub try_it: bool,
}

/// A skill the plugin provides to explain how its tools should be used.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PluginSkill {
    /// Stable short name, unique within the plugin.
    pub name: &'static str,
    /// Human-readable title shown on the plugin page.
    pub display_name: &'static str,
    /// When the agent should use this guidance.
    pub description: &'static str,
    /// Tool names or trailing-`*` prefixes required in the current run.
    pub requires_tools: &'static [&'static str],
    /// Markdown instructions shown in the plugin page and offered to the agent.
    pub instructions: &'static str,
}

/// A connector: one service Jian can reach for an agent, through accounts people add.
///
/// A plugin holds no per-account or per-run state: the same value serves every tenant and every
/// run at once. What changes comes in as the [`AccountContext`].
pub trait Plugin: Send + Sync {
    /// The plugin's id, which stored accounts name it by. It never changes once an account
    /// exists: lowercase letters and digits, up to 16.
    fn id(&self) -> &'static str;

    /// What people call it.
    fn name(&self) -> &'static str;

    /// A sentence on what the plugin gives the agents, for the screen that lists plugins. The
    /// default says nothing.
    fn description(&self) -> &'static str {
        ""
    }

    /// Skills this plugin serves alongside its tools. These remain owned by the plugin and are
    /// not added to Jian's global built-in skill catalog.
    fn skills(&self) -> &'static [PluginSkill] {
        &[]
    }

    /// The user login a plugin's dedicated pages should treat as the current person, if one of
    /// this account's credentials identifies a user. Organization accounts return `None`.
    fn page_identity(&self, _account: &AccountRef) -> Option<String> {
        None
    }

    /// Data for a plugin-owned page, rendered by Jian's app. The page name and query are
    /// plugin-specific; the host remains bound to this one account.
    fn page_data<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _page: &'a str,
        _query: &'a Value,
    ) -> BoxFuture<'a, Result<Value, ToolError>> {
        Box::pin(async { Err(ToolError::new("This plugin does not provide this page.")) })
    }

    /// What a person fills in to connect it through the generic connect flow, so a screen can ask
    /// for it. A plugin that is connected some other way (a sign-in on its own page) has none.
    fn connect_fields(&self) -> Vec<ConnectField> {
        Vec::new()
    }

    /// Whether connecting asks for [`connect_fields`](Self::connect_fields) or sends the person
    /// to the service in their browser.
    fn connect_mode(&self) -> ConnectMode {
        ConnectMode::Fields
    }

    /// The kinds of account it accepts (`oauth`, `token`, `app`), in the words it stores them.
    fn kinds(&self) -> &'static [&'static str];

    /// What it may ask of Jian. Nothing outside this list is open to it.
    fn permissions(&self) -> &'static [Permission];

    /// The routes and webhooks it answers. Only declared here: the server mounts them.
    fn routes(&self) -> &'static [RouteDef] {
        &[]
    }

    /// The tools the account gives its agents. It may depend on the account's kind and
    /// settings; it is called when a run starts, so it does no IO.
    fn tools(&self, account: &AccountRef) -> Vec<ToolDef>;

    /// Whether [`prepare`](Self::prepare) has anything to do for the account. It does no IO. The
    /// default makes every run wait for it.
    fn readiness(&self, _account: &AccountRef) -> Readiness {
        Readiness::Missing
    }

    /// Why the last attempt to get the account ready failed, in words for the owner. It does no
    /// IO and is `None` once an attempt worked (or none was made). The default has no memory.
    fn last_problem(&self, _account: &AccountRef) -> Option<String> {
        None
    }

    /// Gets ready for a run that starts now: reads from the service what [`tools`](Self::tools)
    /// will list (a service's catalog). It may do IO, and it may be slow, so the host bounds
    /// it in time. `Err` is why the account's tools are not there, in words for the owner and
    /// with no secret in them: the run goes on without that account's tools, and a test of the
    /// connection shows it. The default does nothing.
    fn prepare<'a>(&'a self, _ctx: &'a AccountContext<'a>) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }

    /// Asks the service whether an account it suspended may be used again: `Ok` makes the host
    /// mark it active. Nothing kept from before the suspension proves that (a token minted then
    /// may still look fresh), so a plugin that keeps such a thing asks the service anew here. The
    /// default is [`prepare`](Self::prepare).
    fn recheck<'a>(&'a self, ctx: &'a AccountContext<'a>) -> BoxFuture<'a, Result<(), String>> {
        self.prepare(ctx)
    }

    /// Runs one of its tools for the account in `ctx`. `Ok` is the text the model reads; `Err`
    /// is read as the tool's failure, and the model may try something else.
    fn call<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        tool: &'a str,
        input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>>;

    /// A request to one of its [`routes`](Self::routes), already verified as the route says. It
    /// turns what the service said into events for the agents (through
    /// [`AccountContext::emit`]). The default answers nothing.
    fn handle<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _request: &'a WebhookRequest,
    ) -> BoxFuture<'a, Result<(), ToolError>> {
        Box::pin(async { Ok(()) })
    }

    /// Starts connecting an account: remembers what it needs and says where the person goes. The
    /// default answers [`PluginError::Unsupported`].
    fn connect_start<'a>(
        &'a self,
        _ctx: &'a ConnectContext<'a>,
        _request: ConnectStart,
    ) -> BoxFuture<'a, Result<Started, PluginError>> {
        Box::pin(async { Err(PluginError::Unsupported) })
    }

    /// Finishes connecting once the person is back: recalls what it kept and creates the
    /// account. The default answers [`PluginError::Unsupported`].
    fn connect_finish<'a>(
        &'a self,
        _ctx: &'a ConnectContext<'a>,
        _request: ConnectFinish,
    ) -> BoxFuture<'a, Result<AccountRef, PluginError>> {
        Box::pin(async { Err(PluginError::Unsupported) })
    }

    /// The service's own id for the account a relay-verified request is for (matched against the
    /// account config key `externalId`). The default knows none.
    fn external_id(&self, _request: &WebhookRequest) -> Option<String> {
        None
    }

    /// The service's id for this delivery, so a repeat counts once. The default knows none.
    fn delivery_id(&self, _request: &WebhookRequest) -> Option<String> {
        None
    }

    /// Says what an item of the service is, for a thread started about it: whether the account
    /// can have such an item, how a message names it and where a person reads it. It is made from
    /// the item's `kind` and `id` alone, with no IO, so nothing a stranger wrote is in it. The default answers
    /// that the plugin has no items.
    fn item<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _item: ItemRef,
    ) -> BoxFuture<'a, Result<ItemInfo, ToolError>> {
        Box::pin(async { Err(ToolError::new("this plugin has no items to talk about")) })
    }

    /// The things a person can send to an agent from a button, about the items of the service.
    /// The default has none.
    fn actions(&self) -> Vec<ActionDef> {
        Vec::new()
    }

    /// Runs one of its [`actions`](Self::actions): it sends something to the agent by emitting an
    /// [`AgentEvent`](crate::AgentEvent) addressed to it and about the item, with ids and a brief
    /// the plugin writes, never the item's title, body or comments. Work that must happen once
    /// per version of the item takes a claim ([`AccountContext::claim_once`]); `sent` is `false`
    /// when it was held. The default answers that the plugin has no such action.
    fn run_action<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _request: ActionRequest,
    ) -> BoxFuture<'a, Result<ActionOutcome, ToolError>> {
        Box::pin(async { Err(ToolError::new("this plugin has no such action")) })
    }

    /// The command that runs one of its [`machine`](ToolDef::machine) tools on the agent's
    /// machine, with whatever credential it is lent (see [`MachineCommand`]). Answers `Err` for an
    /// account the tool is not for: the host tries the agent's accounts of the plugin in order and
    /// runs the first command it gets. The default answers that the plugin has no such tool.
    fn machine_command<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _tool: &'a str,
        _input: &'a Value,
    ) -> BoxFuture<'a, Result<MachineCommand, ToolError>> {
        Box::pin(async {
            Err(ToolError::new(
                "this plugin has no tool that runs on a machine",
            ))
        })
    }

    /// What a failed machine command means, in words the model can act on, from what it printed
    /// (already masked). `None` leaves the output as it is. The default knows none.
    fn machine_failure(&self, _tool: &str, _input: &Value, _output: &str) -> Option<String> {
        None
    }

    /// A bearer credential the account can lend to another account's calls to the same service
    /// (the other account names this one as the account it borrows from). Asked at each use, so a
    /// renewed credential is the one sent, and never stored by the borrower. The default lends
    /// none.
    fn borrow_token<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
    ) -> BoxFuture<'a, Result<Secret, ToolError>> {
        Box::pin(async { Err(ToolError::new("this plugin lends no credential")) })
    }

    /// Whether accounts may be restricted to selected agents. Each agent can still turn off a
    /// workspace account or choose its tools. The default permits accounts for selected agents.
    fn supports_scoped_accounts(&self) -> bool {
        true
    }

    /// Whether two accounts of this plugin may not share a name, whatever the capitals: the name
    /// is what the agent uses to pick the account in a tool's name. The host enforces it when
    /// accounts are made and renamed. The default allows repeats.
    fn unique_account_names(&self) -> bool {
        false
    }

    /// Whether the account's tools are read from its service (see [`prepare`](Self::prepare)), so
    /// that a person may look at the list and choose which of them an agent gets.
    fn service_tools(&self) -> bool {
        false
    }

    /// Makes an account's settings from what a person changed: `patch` is the change as sent,
    /// `current` the settings now. The plugin alone says which settings exist and what they may
    /// hold; the host keeps what it returns and reads none of it. It does no IO. The default
    /// answers [`PluginError::Unsupported`]: the plugin has no settings to change.
    ///
    /// # Errors
    ///
    /// A refusal in words for the person ([`HostError::Refused`](crate::HostError::Refused)).
    fn account_settings(
        &self,
        _current: &Value,
        _patch: &Value,
    ) -> Result<AccountSettings, PluginError> {
        Err(PluginError::Unsupported)
    }

    /// What the plugin shows of `account` in its settings screen. `secret` is the account's, for a
    /// plugin that reports which credentials are set. It does no IO. The default shows nothing.
    fn account_details(&self, _account: &AccountRef, _secret: Option<&Secret>) -> AccountDetails {
        AccountDetails::default()
    }

    /// Makes the change a person typed to an account: `settings` is the whole of what they typed
    /// (as for [`new_account`](Self::new_account)), `current` and `secret` what the account holds
    /// now, so a credential left blank keeps its value. It does no IO and may refuse. The default
    /// answers [`PluginError::Unsupported`].
    ///
    /// # Errors
    ///
    /// A refusal in words for the person ([`HostError::Refused`](crate::HostError::Refused)).
    fn edit_account(
        &self,
        _current: &AccountRef,
        _secret: Option<&Secret>,
        _name: &str,
        _settings: &Value,
    ) -> Result<AccountEdit, PluginError> {
        Err(PluginError::Unsupported)
    }

    /// Makes the account a person asked for by typing its settings (an address, a command), with
    /// no sign-in to wait for. It does no IO and may refuse the settings. The host stores the
    /// account and its secret, then tries it ([`prepare`](Self::prepare)) and removes it again
    /// when that fails. The default answers [`PluginError::Unsupported`].
    ///
    /// # Errors
    ///
    /// A refusal in words for the person ([`HostError::Refused`](crate::HostError::Refused)).
    fn new_account(&self, _name: &str, _settings: &Value) -> Result<NewAccount, PluginError> {
        Err(PluginError::Unsupported)
    }
}
