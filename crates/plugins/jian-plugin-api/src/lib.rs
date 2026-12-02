//! What a plugin is to Jian: the trait it implements, what it may ask of Jian, and how the
//! accounts an agent reaches become the tools of one run.
//!
//! A plugin connects the agent to a service. It never opens a database,
//! never reads a secret by itself and never reaches into the runtime: it implements [`Plugin`]
//! and, when it runs, gets an [`AccountContext`] whose only doors are the ones in
//! [`PluginHost`] (the account's secret, outbound HTTP, an event for the agent's box), each
//! checked against the [`Permission`]s the plugin declared. `jian-server` implements the host
//! and mounts what a plugin declares; this crate does no IO of its own.
//!
//! # Accounts and scope
//!
//! Every account of a plugin has a [`Scope`]: `shared` (every agent of the workspace) or
//! `agents` (only those listed). [`PluginRegistry::resolve`] is the one place that decides, for
//! one agent, which accounts it reaches and which tools they give. A tool of an account the
//! agent does not reach is not in the list, under any name; nor is one the agent switched off,
//! nor a tool it did not choose ([`Choice`]).
//!
//! # Capabilities
//!
//! What a plugin may need from the build is a Cargo capability, never an edition. A plugin that
//! starts local processes sits behind a feature of its own crate.
//! The routes and webhooks a plugin declares (`RouteDef`, `WebhookRequest`, `Plugin::routes`,
//! `Plugin::handle`) exist only with `webhook-routes`; products compose that capability only into
//! editions that provide externally reachable ingress. Ingress is relay-verified: the Jian relay
//! checks the service's signature and forwards the request (`Verification::Relay`), so a
//! gateway holds no webhook secret.
//!
//! # Connecting
//!
//! A plugin declares its own connect flow ([`Plugin::connect_start`], [`Plugin::connect_finish`])
//! through a [`ConnectContext`], so the gateway knows nothing of any one provider.

mod account;
mod connect;
mod error;
mod host;
mod item;
mod machine;
mod plugin;
mod registry;
#[cfg(feature = "webhook-routes")]
mod route;
mod secret;
mod tool;

pub use account::{AccountId, AccountRef, AgentId, Choice, Scope, ScopedAccount};
pub use connect::{
    ConnectContext, ConnectField, ConnectFinish, ConnectHost, ConnectStart, NewAccount,
    PendingConnect, Started,
};
pub use error::{HostError, PluginError, ToolError};
pub use host::{
    AccountContext, AgentEvent, HttpRequest, HttpResponse, ItemRef, MAX_ITEM_ID_CHARS,
    MAX_ITEM_KIND_CHARS, PluginHost, SecretChange,
};
pub use item::{ActionDef, ActionOutcome, ActionRequest, ItemInfo};
pub use machine::{MACHINE_CHECK_KEY, MachineCommand};
pub use plugin::{AccountDetails, AccountEdit, AccountSettings, Permission, Plugin, Readiness};
pub use registry::{MAX_TOOL_NAME_CHARS, PluginRegistry, ResolvedTool, shadows};
#[cfg(feature = "webhook-routes")]
pub use route::{HttpMethod, RouteDef, Verification, WebhookRequest};
pub use secret::Secret;
pub use tool::ToolDef;
