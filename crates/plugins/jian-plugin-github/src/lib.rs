//! GitHub as a plugin: each installation of a GitHub App is one account of the `github` plugin,
//! and its tools read and change pull requests and issues in the repositories it reaches.
//!
//! Like every plugin it owns no database, secret or socket: the [`AccountContext`] is the one
//! door. The account's vault secret holds the App's private key and, between calls, the
//! installation token; all traffic goes out through the host's HTTP, whose address rules (no
//! private network in the Cloud) therefore apply. The API address is the account's own, so a
//! GitHub Enterprise server and a test's fake use the same code.
//!
//! # Tokens
//!
//! [`token::bearer`] is asked on every call. It answers from the vault while the token has
//! five minutes left and renews it otherwise, once, under the vault's lock, however many calls
//! find it lapsed (see [`token`]). The token is never in a settings value, a tool's answer, an
//! error or a log.
//!
//! # Accounts
//!
//! One account per installation, named by a person. Which one owns a repository is the one
//! installed on its owner ([`account::owner_of`]); each account's tools say which owner they
//! are on, so an agent with several picks by the repository.
//!
//! # Deliveries, items and git
//!
//! With `webhooks` a delivery the relay verified reaches `Plugin::handle`: it turns it into
//! what an agent is told (`webhook`, `handle`) and, for a pull request that wants a review, asks
//! the installation's review agent once per head commit (`review`). The plugin also answers the
//! gateway's other questions about GitHub: what an item is called ([`Plugin::item`]), a review a
//! person asks for ([`review`]) and the git command a machine runs ([`machine`]).
//!
//! # The relay
//!
//! With `relay` the crate also carries the relay's side of GitHub, `relay::GithubRelay`: the
//! install of Jian's one App, the proof that the person can see the installation, the
//! installation tokens the relay mints with the App's key, and the check of the App's webhook
//! deliveries (`webhook::verify`). The relay binary turns it on, a gateway never does.

pub mod account;
pub mod api;
pub mod config;
mod connect;
pub mod error;
pub mod git;
#[cfg(feature = "webhooks")]
mod handle;
mod input;
pub mod issues;
pub mod jwt;
pub mod machine;
pub mod pulls;
#[cfg(feature = "relay")]
pub mod relay;
pub mod review;
pub mod token;
// The relay verifies deliveries with it, the gateway translates them with it.
#[cfg(any(feature = "webhooks", feature = "relay"))]
pub mod webhook;

use futures_util::future::BoxFuture;
#[cfg(feature = "webhooks")]
use jian_plugin_api::WebhookRequest;
use jian_plugin_api::{
    AccountContext, AccountRef, AccountSettings, ActionDef, ActionOutcome, ActionRequest,
    ConnectContext, ConnectField, ConnectFinish, ConnectStart, ItemInfo, ItemRef, MachineCommand,
    Permission, Plugin, PluginError, Secret, Started, ToolDef, ToolError,
};
use serde_json::Value;
use std::sync::Arc;

use crate::api::Api;
use crate::error::GithubError;

/// The id the plugin's accounts name it by.
pub const GITHUB_ID: &str = "github";

/// The kind of account: one installation of an App.
pub const KIND_INSTALLATION: &str = "installation";

/// The kind of account that acts as a person, with a personal access token: no App to register
/// and no webhook, so it needs nothing but the token.
pub const KIND_TOKEN: &str = "token";

/// The GitHub plugin. One value serves every tenant and run; it keeps no state.
#[derive(Default)]
pub struct GithubPlugin;

/// What the plugin may ask of the host: its own secret, HTTP, events for its agents and the claims
/// that make a review happen once per commit. The gateway's own flows (a review asked by hand) run
/// with the same.
#[must_use]
pub fn permissions() -> &'static [Permission] {
    &[
        Permission::Secret,
        Permission::SecretWrite,
        Permission::Http,
        Permission::Events,
        Permission::Claims,
        Permission::Accounts,
    ]
}

/// The plugins this crate has.
#[must_use]
pub fn plugins() -> Vec<Arc<dyn Plugin>> {
    vec![Arc::new(GithubPlugin)]
}

impl Plugin for GithubPlugin {
    fn id(&self) -> &'static str {
        GITHUB_ID
    }

    fn name(&self) -> &'static str {
        "GitHub"
    }

    fn description(&self) -> &'static str {
        "Repositories, issues and pull requests for every agent."
    }

    fn connect_fields(&self) -> Vec<ConnectField> {
        connect::fields()
    }

    fn connect_start<'a>(
        &'a self,
        ctx: &'a ConnectContext<'a>,
        request: ConnectStart,
    ) -> BoxFuture<'a, Result<Started, PluginError>> {
        Box::pin(connect::start(ctx, request))
    }

    fn connect_finish<'a>(
        &'a self,
        ctx: &'a ConnectContext<'a>,
        request: ConnectFinish,
    ) -> BoxFuture<'a, Result<AccountRef, PluginError>> {
        Box::pin(connect::finish(ctx, request))
    }

    fn kinds(&self) -> &'static [&'static str] {
        &[KIND_INSTALLATION, KIND_TOKEN]
    }

    fn permissions(&self) -> &'static [Permission] {
        permissions()
    }

    /// The name picks the installation in a tool's name (`github__<name>__...`).
    fn unique_account_names(&self) -> bool {
        true
    }

    fn account_settings(
        &self,
        current: &Value,
        patch: &Value,
    ) -> Result<AccountSettings, PluginError> {
        account::changed_settings(current, patch)
    }

    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        let mut tools = pulls::defs();
        tools.extend(issues::defs());
        tools.push(machine::def());
        tools
    }

    /// Makes sure the account can get a token, which is the whole of getting ready: a wrong key
    /// or an uninstalled App is told here, and the run goes on without the account's tools.
    fn prepare<'a>(&'a self, ctx: &'a AccountContext<'a>) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            let config = config::Config::parse(&ctx.account().config).map_err(|e| e.to_string())?;
            token::bearer(ctx, &config, None)
                .await
                .map(drop)
                .map_err(|e| e.to_string())
        })
    }

    fn call<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        tool: &'a str,
        input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async move {
            if tool == machine::GIT_TOOL {
                return Err(ToolError::new(
                    "git runs on the agent's machine, not in the gateway",
                ));
            }
            let api = Api::new(ctx)?;
            let answer = match pulls::call(&api, tool, input).await {
                Some(answer) => answer,
                None => issues::call(&api, tool, input).await.unwrap_or_else(|| {
                    Err(GithubError::Input(format!(
                        "there is no GitHub tool `{tool}`"
                    )))
                }),
            };
            Ok(answer?)
        })
    }

    fn item<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        request: ItemRef,
    ) -> BoxFuture<'a, Result<ItemInfo, ToolError>> {
        Box::pin(async move { Ok(review::item(ctx, &request)?) })
    }

    fn borrow_token<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
    ) -> BoxFuture<'a, Result<Secret, ToolError>> {
        Box::pin(async move {
            let config = config::Config::parse(&ctx.account().config)?;
            Ok(token::bearer(ctx, &config, None).await?)
        })
    }

    fn actions(&self) -> Vec<ActionDef> {
        review::actions()
    }

    fn run_action<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        request: ActionRequest,
    ) -> BoxFuture<'a, Result<ActionOutcome, ToolError>> {
        Box::pin(async move { Ok(review::run_action(ctx, &request).await?) })
    }

    fn machine_command<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        tool: &'a str,
        input: &'a Value,
    ) -> BoxFuture<'a, Result<MachineCommand, ToolError>> {
        Box::pin(async move {
            if tool != machine::GIT_TOOL {
                return Err(ToolError::new(format!(
                    "there is no GitHub tool `{tool}` that runs on a machine"
                )));
            }
            Ok(machine::command(ctx, input).await?)
        })
    }

    fn machine_failure(&self, _tool: &str, input: &Value, output: &str) -> Option<String> {
        machine::failure(input, output)
    }

    #[cfg(feature = "webhooks")]
    fn handle<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        request: &'a WebhookRequest,
    ) -> BoxFuture<'a, Result<(), ToolError>> {
        Box::pin(handle::handle(ctx, request))
    }

    #[cfg(feature = "webhooks")]
    fn external_id(&self, request: &WebhookRequest) -> Option<String> {
        handle::external_id(request)
    }

    #[cfg(feature = "webhooks")]
    fn delivery_id(&self, request: &WebhookRequest) -> Option<String> {
        handle::delivery_id(request)
    }
}
