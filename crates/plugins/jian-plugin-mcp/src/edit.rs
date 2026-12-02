//! What the settings screen shows of an MCP account, and changing one: the account's reach (names
//! of its headers and variables, never their values) and the change a person typed, made into the
//! settings and secret the account holds afterwards.

use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use jian_plugin_api::{
    AccountDetails, AccountEdit, AccountRef, HostError, PluginError, Secret as PluginSecret,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::account::{NewServer, build};
use crate::config::{Auth, Credentials, ServerConfig, Transport};

/// The settings keys [`build`] writes; the others belong to something else (the tools switched
/// off) and survive an edit.
const BUILT: [&str; 9] = [
    "transport",
    "url",
    "auth",
    "headers",
    "oauthClientId",
    "command",
    "args",
    "env",
    "revision",
];

/// What a person typed to change a server. Everything is written out, except that a header or
/// variable whose value is `null` keeps the value it has; one left out is removed.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Typed {
    url: Option<String>,
    headers: BTreeMap<String, Option<String>>,
    command: Option<String>,
    args: Vec<String>,
    env: BTreeMap<String, Option<String>>,
    oauth: bool,
    oauth_client_id: Option<String>,
}

fn refused(why: impl std::fmt::Display) -> PluginError {
    PluginError::Host(HostError::Refused(why.to_string()))
}

/// How the account is reached, for the settings screen, and whether it waits for a sign-in.
pub(crate) fn details(account: &AccountRef, secret: Option<&PluginSecret>) -> AccountDetails {
    let config = match ServerConfig::parse(&account.config) {
        Ok(config) => config,
        Err(error) => {
            return AccountDetails {
                broken: Some(error.to_string()),
                ..AccountDetails::default()
            };
        }
    };
    let signed_in = secret
        .map(Credentials::read)
        .and_then(|credentials| credentials.oauth)
        .is_some_and(|login| login.has_login());
    AccountDetails {
        shown: json!({
            "transport": match config.transport {
                Transport::Http => "http",
                Transport::Stdio => "stdio",
            },
            "auth": match config.auth {
                Auth::None => "none",
                Auth::Headers => "headers",
                Auth::Oauth => "oauth",
            },
            "url": config.url,
            "command": config.command,
            "args": config.args,
            "headers": config.headers.iter().map(|h| &h.name).collect::<Vec<_>>(),
            "env": config.env.iter().map(|v| &v.name).collect::<Vec<_>>(),
            "oauthClientId": config.oauth_client_id,
        }),
        needs_sign_in: config.auth == Auth::Oauth && !signed_in,
        broken: None,
    }
}

/// A header or variable as it will be kept: the typed value, or the saved one when none is typed.
fn resolved(
    typed: BTreeMap<String, Option<String>>,
    saved: &BTreeMap<String, String>,
    what: &str,
) -> Result<BTreeMap<String, String>, PluginError> {
    typed
        .into_iter()
        .map(|(name, value)| {
            let value = value
                .or_else(|| saved.get(&name).cloned())
                .ok_or_else(|| refused(format!("{what} {name} has no value")))?;
            Ok((name, value))
        })
        .collect()
}

/// The account as the change leaves it.
///
/// # Errors
///
/// A refusal in words for the person when the change is not a server's.
pub(crate) fn edit(
    current: &AccountRef,
    secret: Option<&PluginSecret>,
    settings: &Value,
) -> Result<AccountEdit, PluginError> {
    let typed: Typed = serde_json::from_value(settings.clone())
        .map_err(|_| refused("the settings are not an MCP server's"))?;
    let old = ServerConfig::parse(&current.config).map_err(refused)?;
    let saved = secret.map(Credentials::read).unwrap_or_default();
    let url = typed.url.map(|u| u.trim().to_owned());
    // The tokens belong to the address and the client they were given for.
    let keeps_login = typed.oauth
        && old.auth == Auth::Oauth
        && old.url.as_deref().map(str::trim) == url.as_deref()
        && old.oauth_client_id == typed.oauth_client_id;
    let server = NewServer {
        transport: old.transport,
        url,
        headers: resolved(typed.headers, &saved.headers, "header")?,
        command: typed.command,
        args: typed.args,
        env: resolved(typed.env, &saved.env, "variable")?,
        oauth: typed.oauth,
        oauth_client_id: typed.oauth_client_id,
    };
    let (mut config, sealed) = build(&server).map_err(refused)?;
    let mut sealed = sealed;
    let mut signed_in = false;
    if keeps_login && let Some(login) = saved.oauth.clone() {
        signed_in = login.has_login();
        let mut credentials = sealed
            .as_ref()
            .map_or_else(Credentials::default, Credentials::read);
        credentials.oauth = Some(login);
        sealed = Some(credentials.seal().map_err(refused)?);
    }
    if let (Some(old), Some(new)) = (current.config.as_object(), config.as_object_mut()) {
        for (key, value) in old {
            if !BUILT.contains(&key.as_str()) {
                new.entry(key.clone()).or_insert_with(|| value.clone());
            }
        }
    }
    // Only the values of the credentials may have changed, which the settings do not show: the
    // plugin trusts what it read for the settings it read them with, so they must differ. Each
    // attempt has its own number: a failed one is taken back, and a plugin that remembers its
    // failure for these settings would otherwise answer the corrected retry without asking.
    let before = current
        .config
        .get("revision")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let attempt = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| u64::try_from(since.as_micros()).unwrap_or(0));
    config["revision"] = Value::from((before + 1).max(attempt));
    Ok(AccountEdit {
        config,
        secret: sealed,
        try_it: !typed.oauth || signed_in,
    })
}
