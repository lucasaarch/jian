//! GitHub as a plugin: each installation of Jian's GitHub App is one account of the `github`
//! plugin, and its tools read and change pull requests and issues in the repositories it reaches.
//!
//! Like every plugin it owns no database, secret or socket: the [`AccountContext`] is the one
//! door. The App and its private key belong to the Jian relay; a gateway reaches it only through
//! the host's relay door ([`Permission::Relay`]), which adds the relay key and the tenant. The
//! account's vault secret holds, between calls, the installation token the relay minted and
//! nothing else. Calls to GitHub go out through the host's HTTP, whose address rules (no private
//! network in the Cloud) therefore apply.
//!
//! # Accounts
//!
//! A person connects in their browser ([`ConnectMode::Browser`], see `connect`): the relay sends
//! them to the App's install page, proves they can see the installation they come back with, and
//! the gateway makes one account for it, named after the user or organization it is on, with
//! `externalId` set to the installation id so the relay's deliveries find it. Which account owns
//! a repository is the one installed on its owner ([`account::owner_of`]); each account's tools
//! say which owner they are on, so an agent with several picks by the repository. An account made
//! with a personal access token by an older version is told to connect again.
//!
//! # Tokens
//!
//! [`token::bearer`] is asked on every call. It answers from the vault while the token has
//! five minutes left and otherwise asks the relay for a new one, once, under the vault's lock,
//! however many calls find it lapsed (see [`token`]). The token is never in a settings value, a
//! tool's answer, an error or a log.
//!
//! # Deliveries, items and git
//!
//! A delivery the relay verified reaches `Plugin::handle`: it turns it into
//! what an agent is told (`webhook`, `handle`) and, for a pull request that wants a review, asks
//! the installation's review agent once per head commit (`review`). The plugin also answers the
//! gateway's other questions about GitHub: what an item is called ([`Plugin::item`]), a review a
//! person asks for ([`review`]) and the git command a machine runs ([`machine`]).
//!
//! # The relay
//!
//! With `relay` the crate also carries the relay's side of GitHub, `relay::GithubRelay`: the
//! install of Jian's one App, the proof that the person can see the installation, the
//! installation tokens the relay mints with the App's key (`jwt`), and the check of the App's
//! webhook deliveries (`webhook::verify`). The relay binary turns it on, a gateway never does, so
//! a gateway build has no code that signs as the App.

pub mod account;
pub mod api;
pub mod config;
mod connect;
pub mod error;
pub mod git;
mod handle;
mod input;
pub mod issues;
#[cfg(feature = "relay")]
pub mod jwt;
pub mod machine;
pub mod pulls;
#[cfg(feature = "relay")]
pub mod relay;
pub mod review;
pub mod token;
// The relay verifies deliveries with it, the gateway translates them with it.
pub mod webhook;

use futures_util::future::BoxFuture;
use jian_plugin_api::WebhookRequest;
use jian_plugin_api::{
    AccountContext, AccountDetails, AccountRef, AccountSettings, ActionDef, ActionOutcome,
    ActionRequest, ConnectContext, ConnectFinish, ConnectMode, ConnectStart, ItemInfo, ItemRef,
    MachineCommand, Permission, Plugin, PluginError, Secret, Started, ToolDef, ToolError,
};
use serde_json::Value;
use std::sync::Arc;

use crate::api::Api;
use crate::error::GithubError;

/// The id the plugin's accounts name it by.
pub const GITHUB_ID: &str = "github";

/// The kind of account: one installation of Jian's GitHub App.
pub const KIND_INSTALLATION: &str = "installation";

/// The kind of an account made with a personal access token by an older version. It stays in
/// [`GithubPlugin::kinds`] for those accounts alone: a kind left out of it makes the gateway skip
/// the account without a word, while kept it is listed and every use of it answers
/// [`GithubError::TokenAccount`], which tells the person to connect again. No connect makes one.
pub const KIND_LEGACY_TOKEN: &str = "token";

/// The GitHub plugin. One value serves every tenant and run; it keeps no state.
#[derive(Default)]
pub struct GithubPlugin;

/// What the plugin may ask of the host: its own secret, HTTP, events for its agents, the claims
/// that make a review happen once per commit, the account a connect makes, and the relay that
/// connects GitHub and mints its tokens. The gateway's own flows (a review asked by hand) run with
/// the same.
#[must_use]
pub fn permissions() -> &'static [Permission] {
    &[
        Permission::Secret,
        Permission::SecretWrite,
        Permission::Http,
        Permission::Events,
        Permission::Claims,
        Permission::Accounts,
        Permission::Relay,
    ]
}

/// Refuses an account of [`KIND_LEGACY_TOKEN`] with the words that tell its person what to do.
fn installation(account: &AccountRef) -> Result<(), GithubError> {
    if account.kind == KIND_LEGACY_TOKEN {
        return Err(GithubError::TokenAccount);
    }
    Ok(())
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

    /// The person installs Jian's App in their browser; there is nothing to fill in.
    fn connect_mode(&self) -> ConnectMode {
        ConnectMode::Browser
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
        &[KIND_INSTALLATION, KIND_LEGACY_TOKEN]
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

    /// None for an old token account: every one of them would only answer "connect again".
    fn tools(&self, account: &AccountRef) -> Vec<ToolDef> {
        if installation(account).is_err() {
            return Vec::new();
        }
        let mut tools = pulls::defs();
        tools.extend(issues::defs());
        tools.push(machine::def());
        tools
    }

    /// Makes sure the account can get a token, which is the whole of getting ready: an uninstalled
    /// App or an old token account is told here, and the run goes on without the account's tools.
    fn prepare<'a>(&'a self, ctx: &'a AccountContext<'a>) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            installation(ctx.account()).map_err(|e| e.to_string())?;
            let config = config::Config::parse(&ctx.account().config).map_err(|e| e.to_string())?;
            token::bearer(ctx, &config, None)
                .await
                .map(drop)
                .map_err(|e| e.to_string())
        })
    }

    /// Has a token minted even when the vault holds one that looks fresh: it may predate the
    /// suspension, and the relay mints none for an installation GitHub still holds suspended.
    fn recheck<'a>(&'a self, ctx: &'a AccountContext<'a>) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            installation(ctx.account()).map_err(|e| e.to_string())?;
            let config = config::Config::parse(&ctx.account().config).map_err(|e| e.to_string())?;
            token::renew(ctx, &config)
                .await
                .map(drop)
                .map_err(|e| e.to_string())
        })
    }

    /// An old token account is shown as broken, with the words that say to connect again.
    fn account_details(&self, account: &AccountRef, _secret: Option<&Secret>) -> AccountDetails {
        AccountDetails {
            broken: installation(account).err().map(|e| e.to_string()),
            ..AccountDetails::default()
        }
    }

    fn call<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        tool: &'a str,
        input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async move {
            installation(ctx.account())?;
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
        Box::pin(async move {
            installation(ctx.account())?;
            Ok(review::item(ctx, &request)?)
        })
    }

    fn borrow_token<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
    ) -> BoxFuture<'a, Result<Secret, ToolError>> {
        Box::pin(async move {
            installation(ctx.account())?;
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
        Box::pin(async move {
            installation(ctx.account())?;
            Ok(review::run_action(ctx, &request).await?)
        })
    }

    fn machine_command<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        tool: &'a str,
        input: &'a Value,
    ) -> BoxFuture<'a, Result<MachineCommand, ToolError>> {
        Box::pin(async move {
            installation(ctx.account())?;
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

    fn handle<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        request: &'a WebhookRequest,
    ) -> BoxFuture<'a, Result<(), ToolError>> {
        Box::pin(handle::handle(ctx, request))
    }

    fn external_id(&self, request: &WebhookRequest) -> Option<String> {
        handle::external_id(request)
    }

    fn delivery_id(&self, request: &WebhookRequest) -> Option<String> {
        handle::delivery_id(request)
    }
}
