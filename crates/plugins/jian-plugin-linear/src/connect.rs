//! Connecting a Linear workspace through the gateway's generic connect flow: [`start`] says where
//! the person approves the sign-in, [`finish`] trades the code they come back with for tokens,
//! asks Linear which workspace it is and makes the account.
//!
//! With no `clientId` in the settings the sign-in uses Jian's own Linear application, which the
//! relay holds (see `relayed`): the owner makes nothing in Linear. With `clientId` (and
//! `clientSecret`, optional) it uses an application the owner made instead, signed in to from the
//! gateway directly. Either way `actorApp`, `apiBase` and `authBase` may be set when they differ
//! from the defaults, and `accountId` signs in again to an account that exists: a token that can no
//! longer be refreshed is mended without making a second account.
//!
//! What is kept between the two calls is the gateway's pending connect. The PKCE verifier and the
//! client secret are its one sealed secret; the rest, which is no secret, is its data. The
//! `state` sent to Linear is the reference the gateway minted, and a callback that brings another
//! one is refused. The client secret goes into the account's vault secret, never into its
//! settings.

mod relayed;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_plugin_api::{
    AccountId, AccountRef, ConnectContext, ConnectFinish, ConnectStart, HostError, HttpRequest,
    NewAccount, PendingConnect, PluginError, Secret, Started,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;

use crate::KIND_WORKSPACE;
use crate::config::{Config, Credentials, DEFAULT_API_BASE, DEFAULT_AUTH_BASE, OAuthApp};
use crate::error::LinearError;
use crate::ids::id as plain_id;
use crate::oauth::{APP_SCOPES, SCOPES, apply, random, read_tokens, same, token_http};

const NOT_STARTED: &str = "this sign-in was not started here, or was already used";

/// What a person says about the OAuth application they connect.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    client_id: String,
    client_secret: Option<String>,
    api_base: Option<String>,
    auth_base: Option<String>,
    actor_app: bool,
    /// The account to sign in to again, instead of making one.
    account_id: Option<String>,
}

/// What the start keeps for the finish, besides the secret. No secret is in it.
#[derive(Serialize, Deserialize)]
struct Kept {
    client_id: String,
    config: Config,
    account_id: Option<String>,
    /// Whose application the sign-in went through.
    #[serde(default)]
    app: OAuthApp,
}

/// The pending connect's one secret.
#[derive(Serialize, Deserialize)]
struct Sealed {
    verifier: String,
    client_secret: Option<String>,
}

/// The workspace identity is also the account's readable name and unique tool namespace.
struct Workspace {
    id: String,
    name: Option<String>,
}

/// What Linear's redirect brings besides the `state`.
#[derive(Deserialize)]
struct Callback {
    code: String,
}

fn refused(why: impl std::fmt::Display) -> PluginError {
    PluginError::Host(HostError::Refused(why.to_string()))
}

fn config_of(settings: &Settings) -> Result<Config, LinearError> {
    Config {
        api_base: settings
            .api_base
            .clone()
            .unwrap_or_else(|| DEFAULT_API_BASE.to_owned()),
        auth_base: settings
            .auth_base
            .clone()
            .unwrap_or_else(|| DEFAULT_AUTH_BASE.to_owned()),
        actor_app: settings.actor_app,
        external_id: None,
    }
    .validated()
}

/// Starts a sign-in: keeps the PKCE verifier and says where the person approves. `return_to` is
/// where Linear sends them back, with `code` and `state`, for [`finish`].
///
/// # Errors
///
/// A refusal in words for the person, with no secret in it.
pub(crate) async fn start(
    ctx: &ConnectContext<'_>,
    request: ConnectStart,
) -> Result<Started, PluginError> {
    let settings: Settings = serde_json::from_value(request.settings)
        .map_err(|_| refused("the settings are not a Linear application's"))?;
    let client_id = settings.client_id.trim().to_owned();
    if client_id.len() > 200 {
        return Err(refused("the OAuth client id is too long"));
    }
    let redirect = Url::parse(&request.return_to)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.host().is_some())
        .ok_or_else(|| refused("the redirect address must be an http or https URL"))?;
    let config = config_of(&settings).map_err(refused)?;
    if let Some(id) = &settings.account_id {
        ctx.account(&AccountId::new(id.clone()))
            .await?
            .ok_or_else(|| refused("there is no such Linear account to sign in to"))?;
    }
    let kept = Kept {
        client_id,
        config,
        account_id: settings.account_id,
        app: OAuthApp::Own,
    };
    if kept.client_id.is_empty() {
        return relayed::start(ctx, request.account_ref, redirect, kept).await;
    }
    let (client_id, config) = (&kept.client_id, &kept.config);
    let verifier = random(32).map_err(refused)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let scope = if config.actor_app {
        format!("{SCOPES},{APP_SCOPES}")
    } else {
        SCOPES.to_owned()
    };
    let mut address = Url::parse(&format!("{}/oauth/authorize", config.auth_base))
        .map_err(|_| refused("the authorization address is not a URL"))?;
    {
        let mut query = address.query_pairs_mut();
        query
            .append_pair("response_type", "code")
            .append_pair("client_id", client_id)
            .append_pair("redirect_uri", redirect.as_str())
            .append_pair("scope", &scope)
            .append_pair("state", &request.account_ref)
            .append_pair("code_challenge", &challenge)
            .append_pair("code_challenge_method", "S256");
        if config.actor_app {
            query.append_pair("actor", "app");
        }
    }
    let sealed = serde_json::to_string(&Sealed {
        verifier,
        client_secret: settings.client_secret.filter(|s| !s.is_empty()),
    })
    .map_err(|_| refused("the sign-in could not be kept"))?;
    ctx.remember(PendingConnect {
        account_ref: request.account_ref,
        verifier: Some(Secret::new(sealed)),
        return_to: redirect.into(),
        data: json!(kept),
    })
    .await?;
    Ok(Started {
        open_url: address.into(),
    })
}

/// Which Linear workspace the token is for: what a delivery's `organizationId` names. Best
/// effort for a person who signs in again, required for a new account (a delivery could not find
/// it otherwise).
async fn workspace(
    ctx: &ConnectContext<'_>,
    config: &Config,
    token: &str,
) -> Result<Workspace, LinearError> {
    let response = ctx
        .http(HttpRequest {
            method: "POST".to_owned(),
            url: format!("{}/graphql", config.api_base),
            headers: vec![
                ("authorization".to_owned(), format!("Bearer {token}")),
                ("content-type".to_owned(), "application/json".to_owned()),
                ("accept".to_owned(), "application/json".to_owned()),
            ],
            body: Some(
                json!({ "query": "query { organization { id name } }", "variables": {} })
                    .to_string()
                    .into_bytes(),
            ),
        })
        .await
        .map_err(|error| LinearError::Transport(error.to_string()))?;
    let body: Value = serde_json::from_slice(&response.body).unwrap_or(Value::Null);
    let organization = &body["data"]["organization"];
    organization["id"]
        .as_str()
        .and_then(plain_id)
        .filter(|_| response.status < 400)
        .map(|id| Workspace {
            id: id.to_owned(),
            name: organization["name"].as_str().map(str::to_owned),
        })
        .ok_or_else(|| LinearError::Input("Linear did not say which workspace this is".to_owned()))
}

/// Finishes a sign-in: checks `state` against the reference the sign-in was started under,
/// trades `code` for tokens, learns the workspace and makes the account with them, or replaces
/// the secret of the one it was for. The gateway hands the pending connect back once, so a
/// sign-in finishes once and a failed one makes nothing.
///
/// # Errors
///
/// A refusal in words for the person, with no secret or code in it.
pub(crate) async fn finish(
    ctx: &ConnectContext<'_>,
    request: ConnectFinish,
) -> Result<AccountRef, PluginError> {
    let pending = ctx
        .recall(&request.account_ref)
        .await?
        .ok_or_else(|| refused(NOT_STARTED))?;
    let state = request.params["state"].as_str().unwrap_or_default();
    if !same(state, &request.account_ref) {
        return Err(refused(NOT_STARTED));
    }
    let kept: Kept = serde_json::from_value(pending.data).map_err(|_| refused(NOT_STARTED))?;
    let sealed: Sealed = pending
        .verifier
        .and_then(|secret| serde_json::from_str(secret.expose()).ok())
        .ok_or_else(|| refused(NOT_STARTED))?;
    if kept.app == OAuthApp::Relay {
        return relayed::finish(ctx, request.handle, kept, &sealed.verifier).await;
    }
    let callback: Callback = serde_json::from_value(request.params)
        .map_err(|_| refused("the address the person came back to has no code"))?;
    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("code", callback.code.as_str()),
        ("redirect_uri", pending.return_to.as_str()),
        ("client_id", kept.client_id.as_str()),
        ("code_verifier", sealed.verifier.as_str()),
    ];
    if let Some(secret) = &sealed.client_secret {
        form.push(("client_secret", secret.as_str()));
    }
    let answer = ctx
        .http(token_http(&kept.config, &form))
        .await
        .map_err(|error| refused(LinearError::Transport(error.to_string())))?;
    let tokens = read_tokens(&answer).map_err(refused)?;
    let mut credentials = Credentials {
        client_id: kept.client_id.clone(),
        client_secret: sealed.client_secret,
        ..Credentials::default()
    };
    apply(&mut credentials, tokens);
    keep(ctx, kept, &credentials, None).await
}

/// Makes the account with `credentials`, or replaces the secret of the one the sign-in was for.
/// `workspace_id` is the Linear workspace when the sign-in already learnt it; otherwise Linear is
/// asked with the new token.
async fn keep(
    ctx: &ConnectContext<'_>,
    kept: Kept,
    credentials: &Credentials,
    workspace_info: Option<Workspace>,
) -> Result<AccountRef, PluginError> {
    let token = credentials.access_token.clone().unwrap_or_default();
    let secret = credentials.seal().map_err(refused)?;
    if let Some(id) = kept.account_id {
        let id = AccountId::new(id);
        let account = ctx
            .account(&id)
            .await?
            .ok_or_else(|| refused("there is no such Linear account to sign in to"))?;
        ctx.replace_secret(&id, secret).await?;
        return Ok(account);
    }
    let workspace = match workspace_info {
        Some(workspace) => workspace,
        None => workspace(ctx, &kept.config, &token)
            .await
            .map_err(refused)?,
    };
    let workspace_name = workspace
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty());
    let account_name = match workspace_name {
        Some(name) => name.to_owned(),
        None => random_workspace_name()?,
    };
    let mut config = kept.config;
    config.external_id = Some(workspace.id.clone());
    let config = serde_json::to_value(&config).map_err(|_| refused("the settings are unusable"))?;
    let make_account = |name| NewAccount {
        name,
        kind: KIND_WORKSPACE.to_owned(),
        config: config.clone(),
        secret: Some(Secret::new(secret.expose())),
    };
    match ctx.create_account(make_account(account_name.clone())).await {
        Err(PluginError::Host(HostError::NameTaken)) => {
            let unique_name = if workspace_name.is_some() {
                suffixed_workspace_name(&account_name, &workspace.id)
            } else {
                random_workspace_name()?
            };
            ctx.create_account(make_account(unique_name)).await
        }
        result => result,
    }
}

/// A readable fallback when Linear does not include a workspace name in its OAuth response.
fn random_workspace_name() -> Result<String, PluginError> {
    const FIRST: [&str; 16] = [
        "amber", "brisk", "calm", "cedar", "cobalt", "crisp", "dawn", "ember", "gentle", "golden",
        "lunar", "mellow", "quiet", "silver", "swift", "velvet",
    ];
    const SECOND: [&str; 16] = [
        "badger", "comet", "finch", "forest", "harbor", "heron", "maple", "meadow", "otter",
        "panda", "quartz", "raven", "river", "sparrow", "willow", "wren",
    ];
    let mut random = [0_u8; 2];
    getrandom::fill(&mut random).map_err(|_| refused("a workspace name could not be generated"))?;
    Ok(format!(
        "{}-{}",
        FIRST[usize::from(random[0] & 15)],
        SECOND[usize::from(random[1] & 15)]
    ))
}

/// Keeps two Linear workspaces with the same display name distinct in Jian.
fn suffixed_workspace_name(name: &str, workspace_id: &str) -> String {
    let suffix = workspace_id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .rev()
        .take(6)
        .collect::<String>()
        .chars()
        .rev()
        .collect::<String>();
    let max_prefix = 80_usize.saturating_sub(suffix.chars().count() + 3);
    let prefix = name.chars().take(max_prefix).collect::<String>();
    format!("{} ({suffix})", prefix.trim_end())
}
