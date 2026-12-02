//! The trait a plugin implements.

use futures_util::future::BoxFuture;
use serde_json::Value;

use crate::account::AccountRef;
use crate::connect::{ConnectContext, ConnectFinish, ConnectStart, Started};
use crate::error::{PluginError, ToolError};
use crate::host::AccountContext;
use crate::host::ItemRef;
use crate::item::{ActionDef, ActionOutcome, ActionRequest, ItemInfo};
use crate::machine::MachineCommand;
#[cfg(feature = "webhook-routes")]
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
    /// Put an event in the box of the agents that reach the account.
    Events,
    /// Create accounts while connecting.
    Accounts,
    /// Take one-time claims, so work happens once however often the service repeats itself.
    Claims,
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

    /// The kinds of account it accepts (`oauth`, `token`, `app`), in the words it stores them.
    fn kinds(&self) -> &'static [&'static str];

    /// What it may ask of Jian. Nothing outside this list is open to it.
    fn permissions(&self) -> &'static [Permission];

    /// The routes and webhooks it answers. Only declared here: the server mounts them. Only with
    /// `webhook-routes`.
    #[cfg(feature = "webhook-routes")]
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

    /// Gets ready for a run that starts now: reads from the service what [`tools`](Self::tools)
    /// will list (an MCP server's catalog). It may do IO, and it may be slow, so the host bounds
    /// it in time. `Err` is why the account's tools are not there, in words for the owner and
    /// with no secret in them: the run goes on without that account's tools, and a test of the
    /// connection shows it. The default does nothing.
    fn prepare<'a>(&'a self, _ctx: &'a AccountContext<'a>) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async { Ok(()) })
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
    /// [`AccountContext::emit`]). The default answers nothing. Only with `webhook-routes`.
    #[cfg(feature = "webhook-routes")]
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
    /// account config key `externalId`). The default knows none. Only with `webhook-routes`.
    #[cfg(feature = "webhook-routes")]
    fn external_id(&self, _request: &WebhookRequest) -> Option<String> {
        None
    }

    /// The service's id for this delivery, so a repeat counts once. The default knows none. Only
    /// with `webhook-routes`.
    #[cfg(feature = "webhook-routes")]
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
}
