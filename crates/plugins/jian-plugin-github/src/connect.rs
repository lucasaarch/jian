//! Connecting with a personal access token through the gateway's generic connect flow.
//!
//! [`start`] asks GitHub whose the token is before anything is kept, so a wrong or expired token
//! is told to the person who pasted it. What it learns waits as the pending connect, the token
//! sealed as its one secret; [`finish`] makes the account from it, named after the login GitHub
//! gave. Nothing leaves the gateway to the person's browser: the address `start` answers with is
//! where they already are.

use jian_plugin_api::{
    ConnectContext, ConnectField, ConnectFinish, ConnectStart, HostError, NewAccount,
    PendingConnect, PluginError, Started,
};
use serde::Deserialize;
use serde_json::json;

use crate::KIND_TOKEN;
use crate::account::{build_token, login_of, whoami};

/// What the person fills in.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    token: String,
    api_base: Option<String>,
}

fn refused(why: impl std::fmt::Display) -> PluginError {
    PluginError::Host(HostError::Refused(why.to_string()))
}

/// Where a person makes a token: a fine-grained one with read and write on the repositories an
/// agent may touch.
const TOKENS_URL: &str = "https://github.com/settings/personal-access-tokens/new";

/// What a person fills in to connect.
pub(crate) fn fields() -> Vec<ConnectField> {
    vec![ConnectField {
        key: "token",
        label: "Personal access token",
        secret: true,
        optional: false,
        help: "Make one with access to the repositories agents may use. It is kept in the vault and never shown again.",
        help_url: Some(TOKENS_URL),
    }]
}

/// Checks the token with GitHub and keeps what the finish needs.
///
/// # Errors
///
/// A refusal in words for the person, with no token in it.
pub(crate) async fn start(
    ctx: &ConnectContext<'_>,
    request: ConnectStart,
) -> Result<Started, PluginError> {
    let settings: Settings = serde_json::from_value(request.settings)
        .map_err(|_| refused("the settings are not a token's"))?;
    let token = settings.token.trim();
    if token.is_empty() {
        return Err(refused("paste the token"));
    }
    let api_base = settings
        .api_base
        .as_deref()
        .map(str::trim)
        .filter(|base| !base.is_empty());
    let asked = whoami(token, api_base).map_err(refused)?;
    let answer = ctx
        .http(asked)
        .await
        .map_err(|error| refused(format!("could not reach GitHub: {error}")))?;
    let login = login_of(answer.status, &answer.body).map_err(refused)?;
    let (config, secret) = build_token(&login, token, api_base).map_err(refused)?;
    ctx.remember(PendingConnect {
        account_ref: request.account_ref,
        verifier: Some(secret),
        return_to: request.return_to.clone(),
        data: json!({ "login": login, "config": config }),
    })
    .await?;
    Ok(Started {
        open_url: request.return_to,
    })
}

/// Makes the account the start checked.
///
/// # Errors
///
/// A refusal when the connect was not started here or was already used, or when an account on
/// that login exists.
pub(crate) async fn finish(
    ctx: &ConnectContext<'_>,
    request: ConnectFinish,
) -> Result<jian_plugin_api::AccountRef, PluginError> {
    let pending = ctx
        .recall(&request.account_ref)
        .await?
        .ok_or_else(|| refused("this connect was not started here, or was already used"))?;
    let login = pending.data["login"]
        .as_str()
        .ok_or_else(|| refused("this connect has no login"))?
        .to_owned();
    ctx.create_account(NewAccount {
        name: login,
        kind: KIND_TOKEN.to_owned(),
        config: pending.data["config"].clone(),
        secret: pending.verifier,
    })
    .await
}
