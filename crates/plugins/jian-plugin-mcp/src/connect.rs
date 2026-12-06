//! Connecting an MCP server that signs people in with OAuth, through the gateway's generic
//! connect flow: [`start`] finds the authorization server, registers Jian there when it has to,
//! and says where the person approves; [`finish`] trades the code they come back with for tokens
//! and makes the account (or, for one that exists already, replaces its tokens).
//!
//! The settings of the start are `{ url, transport }`, plus `oauthClientId` for an authorization
//! server that cannot register a client by itself.
//! `{ url, borrowFrom, headers, disabledTools }` instead makes a server that calls with the token of
//! another account of the home (see [`borrow`]): no sign-in, the account exists when the start
//! answers. `{ accountId }` instead signs in again to an
//! account that exists (its address and client id are the account's own): a token that can no
//! longer be refreshed is mended without making a second account.
//!
//! What is kept between the two calls is the gateway's pending connect. The PKCE verifier and a
//! client secret the registration may have returned are its one sealed secret; the rest, which is
//! no secret, is its data. The `state` sent to the authorization server is the reference the
//! gateway minted, so the page the person lands on has what finish needs, and a callback that
//! brings another one is refused.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_plugin_api::{
    AccountId, AccountRef, ConnectContext, ConnectFinish, ConnectStart, HostError, NewAccount,
    PendingConnect, PluginError, Secret, Started,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;

use crate::account::{NewServer, build};
use crate::config::{Auth, Credentials, ServerConfig, Transport};
use crate::oauth::{
    Fetch, OAuthState, PublicOnly, apply, discover, random, register, same, token_request,
};

const NOT_STARTED: &str = "this sign-in was not started here, or was already used";

/// What a person says about the server they connect.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    url: Option<String>,
    transport: Option<String>,
    oauth_client_id: Option<String>,
    account_id: Option<String>,
    /// The id of another account of the home whose token the server is called with. No sign-in
    /// is needed: the account is made at once.
    borrow_from: Option<String>,
    /// Headers the server is called with besides the borrowed `Authorization`; the values go to
    /// the vault.
    headers: std::collections::BTreeMap<String, String>,
    /// Tools of the server the agents never get.
    disabled_tools: Vec<String>,
}

/// What the start keeps for the finish, besides the secret. No secret is in it.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    name: String,
    url: String,
    client_id: String,
    token_endpoint: String,
    oauth_client_id: Option<String>,
    account_id: Option<String>,
    /// The account's requests go to public hosts only, the token request of the finish too.
    #[serde(default)]
    public_only: bool,
}

/// The pending connect's one secret.
#[derive(Serialize, Deserialize)]
struct Sealed {
    verifier: String,
    client_secret: Option<String>,
}

/// What the callback brings.
#[derive(Deserialize)]
struct Callback {
    code: String,
    state: String,
}

fn refused(why: impl Into<String>) -> PluginError {
    PluginError::Host(HostError::Refused(why.into()))
}

/// The server a connect is for.
struct Target {
    url: String,
    oauth_client_id: Option<String>,
    account: Option<AccountId>,
    public_only: bool,
}

async fn target(ctx: &ConnectContext<'_>, settings: Settings) -> Result<Target, PluginError> {
    if let Some(id) = settings.account_id {
        let id = AccountId::new(id);
        let account = ctx
            .account(&id)
            .await?
            .ok_or_else(|| refused("there is no such MCP server to sign in to"))?;
        let config = ServerConfig::parse(&account.config).map_err(|e| refused(e.to_string()))?;
        if config.transport != Transport::Http || config.auth != Auth::Oauth {
            return Err(refused("this server is not set up to sign in with OAuth"));
        }
        return Ok(Target {
            url: config.url.unwrap_or_default(),
            oauth_client_id: config.oauth_client_id,
            account: Some(id),
            public_only: config.public_only,
        });
    }
    let transport = match settings.transport.as_deref() {
        None | Some("http") => Transport::Http,
        Some("stdio") => Transport::Stdio,
        Some(_) => return Err(refused("an MCP server is reached over http or stdio")),
    };
    let server = NewServer {
        transport,
        url: settings.url,
        oauth: true,
        oauth_client_id: settings.oauth_client_id,
        ..NewServer::default()
    };
    // The same checks as adding the server, so what finish makes is what was asked for.
    build(&server).map_err(refused)?;
    Ok(Target {
        url: server.url.unwrap_or_default().trim().to_owned(),
        oauth_client_id: server.oauth_client_id,
        account: None,
        public_only: false,
    })
}

/// Starts a login: finds the authorization server, registers Jian there when no client was
/// given, keeps the PKCE verifier and says where the person approves. `return_to` is where the
/// authorization server sends them back, with `code` and `state`.
///
/// # Errors
///
/// A refusal in words for the person, with no secret in it.
pub(crate) async fn start(
    ctx: &ConnectContext<'_>,
    request: ConnectStart,
) -> Result<Started, PluginError> {
    let settings: Settings = serde_json::from_value(request.settings)
        .map_err(|_| refused("the settings are not an MCP server's"))?;
    if settings.borrow_from.is_some() {
        return borrow(ctx, request.name, request.return_to, settings).await;
    }
    let redirect = Url::parse(&request.return_to)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .ok_or_else(|| refused("the redirect address must be an http or https URL"))?;
    let target = target(ctx, settings).await?;
    let public = PublicOnly(ctx);
    let fetch: &dyn Fetch = if target.public_only { &public } else { ctx };
    let endpoints = discover(fetch, &target.url).await.map_err(refused)?;
    let (client_id, client_secret) = match (&target.oauth_client_id, &endpoints.registration) {
        (Some(id), _) => (id.clone(), None),
        (None, Some(registration)) => register(fetch, registration, redirect.as_str())
            .await
            .map_err(refused)?,
        (None, None) => {
            return Err(refused(
                "this server's authorization server does not register clients by itself; \
                 give the account a client id",
            ));
        }
    };
    let verifier = random(32).map_err(refused)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut address = Url::parse(&endpoints.authorization)
        .map_err(|_| refused("the authorization address is not a URL"))?;
    address
        .query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &client_id)
        .append_pair("redirect_uri", redirect.as_str())
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", &request.account_ref)
        // RFC 8707: the token is for this server.
        .append_pair("resource", &target.url);
    let kept = Kept {
        name: request.name,
        url: target.url,
        client_id,
        token_endpoint: endpoints.token,
        oauth_client_id: target.oauth_client_id,
        account_id: target.account.map(|id| id.to_string()),
        public_only: target.public_only,
    };
    let sealed = serde_json::to_string(&Sealed {
        verifier,
        client_secret,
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

/// Makes a server that calls with a token borrowed from another account (`borrowFrom`): the
/// token is asked for at each use, so a renewed one is the one sent, and it is in neither the
/// settings nor the vault, where only the other headers are. There is no sign-in to wait for, so
/// the account exists when this answers and the person is sent straight back.
async fn borrow(
    ctx: &ConnectContext<'_>,
    name: String,
    return_to: String,
    settings: Settings,
) -> Result<Started, PluginError> {
    let from = settings
        .borrow_from
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| refused("borrowFrom names the account whose token the server uses"))?;
    if settings
        .headers
        .keys()
        .any(|header| header.eq_ignore_ascii_case("authorization"))
    {
        return Err(refused(
            "the Authorization header is the borrowed token; do not set it",
        ));
    }
    let server = NewServer {
        transport: Transport::Http,
        url: settings.url.clone(),
        headers: settings.headers.clone(),
        ..NewServer::default()
    };
    let (mut config, secret) = build(&server).map_err(refused)?;
    // Named here with no value in the vault: the host adds the token when the server is called.
    config["auth"] = json!("headers");
    config["headers"] = json!(
        std::iter::once("Authorization")
            .chain(settings.headers.keys().map(String::as_str))
            .map(|name| json!({ "name": name }))
            .collect::<Vec<_>>()
    );
    config["disabledTools"] = json!(settings.disabled_tools);
    config["borrowFrom"] = json!(from);
    ctx.create_account(NewAccount {
        name,
        kind: "server".to_owned(),
        config,
        secret,
    })
    .await?;
    Ok(Started {
        open_url: return_to,
    })
}

/// Finishes a login: checks `state` against the reference the login was started under, trades
/// `code` for tokens, and makes the account with them, or replaces the tokens of the one it was
/// for. The gateway hands the pending connect back once, so a login finishes once.
///
/// # Errors
///
/// A refusal in words for the person, with no secret in it.
pub(crate) async fn finish(
    ctx: &ConnectContext<'_>,
    request: ConnectFinish,
) -> Result<AccountRef, PluginError> {
    let pending = ctx
        .recall(&request.account_ref)
        .await?
        .ok_or_else(|| refused(NOT_STARTED))?;
    let callback: Callback = serde_json::from_value(request.params)
        .map_err(|_| refused("the address the person came back to has no code and state"))?;
    if !same(&callback.state, &request.account_ref) {
        return Err(refused(NOT_STARTED));
    }
    let kept: Kept = serde_json::from_value(pending.data).map_err(|_| refused(NOT_STARTED))?;
    let sealed: Sealed = pending
        .verifier
        .and_then(|secret| serde_json::from_str(secret.expose()).ok())
        .ok_or_else(|| refused(NOT_STARTED))?;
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
    let public = PublicOnly(ctx);
    let fetch: &dyn Fetch = if kept.public_only { &public } else { ctx };
    let tokens = token_request(fetch, &kept.token_endpoint, &form)
        .await
        .map_err(refused)?;
    let mut oauth = OAuthState {
        client_id: Some(kept.client_id),
        client_secret: sealed.client_secret,
        token_endpoint: Some(kept.token_endpoint),
        ..OAuthState::default()
    };
    apply(&mut oauth, tokens);
    let secret = Credentials {
        oauth: Some(oauth),
        ..Credentials::default()
    }
    .seal()
    .map_err(|e| refused(e.to_string()))?;
    if let Some(id) = kept.account_id {
        let id = AccountId::new(id);
        ctx.replace_secret(&id, secret).await?;
        return ctx
            .account(&id)
            .await?
            .ok_or_else(|| refused("there is no such MCP server to sign in to"));
    }
    let (config, _): (Value, _) = build(&NewServer {
        transport: Transport::Http,
        url: Some(kept.url),
        oauth: true,
        oauth_client_id: kept.oauth_client_id,
        ..NewServer::default()
    })
    .map_err(refused)?;
    ctx.create_account(NewAccount {
        name: kept.name,
        kind: "server".to_owned(),
        config,
        secret: Some(secret),
    })
    .await
}
