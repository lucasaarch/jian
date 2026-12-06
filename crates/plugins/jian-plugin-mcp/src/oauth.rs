//! What an OAuth server needs besides the sign-in itself (see `crate::connect`, which starts
//! and finishes it): discovery, dynamic client registration, the token endpoint, and refreshing
//! the access token.
//!
//! What a login leaves is in the account's one vault secret (see
//! [`crate::config::Credentials`]): the registered client and the tokens. All requests go through
//! the host's door, so its limits and its refusal of private addresses cover the authorization
//! server too, which is an address the MCP server named.
//!
//! # Concurrency
//!
//! Refreshing rotates the refresh token on most servers, so two refreshes at once would make the
//! second fail with a token the first already spent. A refresh therefore runs inside
//! [`AccountContext::update_secret`], which the host serialises per secret (across processes
//! too, when the vault is a database): whoever gets the lock first refreshes, and the others,
//! when their turn comes, find a fresh token already stored and use it.
//!
//! # Not covered
//!
//! The metadata is found from the server's origin and the issuer's address, not from the
//! `WWW-Authenticate` header of a 401, and a client secret is used when registration returns one
//! but never asked for. No scope is requested: the server decides what the token may do.

use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, ConnectContext, HttpRequest, HttpResponse, PluginError, Secret,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

use crate::config::Credentials;
use crate::error::McpError;

/// Where a request to an authorization server is sent from: the account's context once there is
/// an account, the connect context while there is not yet.
pub(crate) trait Fetch: Sync {
    /// Sends `request` and reads the answer.
    fn fetch(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, PluginError>>;
}

impl Fetch for AccountContext<'_> {
    fn fetch(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, PluginError>> {
        Box::pin(self.http(request))
    }
}

impl Fetch for ConnectContext<'_> {
    fn fetch(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, PluginError>> {
        Box::pin(self.http(request))
    }
}

/// A context whose requests go to public https hosts only: an account whose address came from a
/// marketplace's plugin (see [`crate::config::ServerConfig::public_only`]).
pub(crate) struct PublicOnly<'a, C>(pub &'a C);

impl Fetch for PublicOnly<'_, AccountContext<'_>> {
    fn fetch(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, PluginError>> {
        Box::pin(self.0.http_public(request))
    }
}

impl Fetch for PublicOnly<'_, ConnectContext<'_>> {
    fn fetch(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, PluginError>> {
        Box::pin(self.0.http_public(request))
    }
}

/// A token is renewed this many seconds before it expires, so one that is about to lapse does not
/// fail a request on the way.
const EARLY: u64 = 60;

/// How long a token lives when the server does not say.
const DEFAULT_LIFETIME: u64 = 3600;

/// What the vault keeps of an OAuth login. Prints no token.
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct OAuthState {
    /// The client the server registered for Jian (or the one the account was given).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    /// Its secret, for a server that registers a confidential client.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_secret: Option<String>,
    /// Where tokens are asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_endpoint: Option<String>,
    /// The token sent with every request.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access_token: Option<String>,
    /// The token that makes a new access token.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    /// When the access token lapses, in seconds since the Unix epoch.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
}

impl std::fmt::Debug for OAuthState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("OAuthState(<redacted>)")
    }
}

impl OAuthState {
    /// Whether someone has signed in: there is a token, or one that can be renewed.
    #[must_use]
    pub fn has_login(&self) -> bool {
        self.access_token.is_some() || self.refresh_token.is_some()
    }

    /// The values a message must never show.
    #[must_use]
    pub fn secret_values(&self) -> Vec<&str> {
        [&self.client_secret, &self.access_token, &self.refresh_token]
            .into_iter()
            .filter_map(|value| value.as_deref())
            .collect()
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// The access token, when there is one that is not about to lapse.
fn fresh(credentials: &Credentials) -> Option<String> {
    let oauth = credentials.oauth.as_ref()?;
    let token = oauth.access_token.as_ref()?;
    (oauth.expires_at.unwrap_or(0) > now() + EARLY).then(|| token.clone())
}

pub(crate) fn random(bytes: usize) -> Result<String, String> {
    let mut buffer = vec![0_u8; bytes];
    getrandom::fill(&mut buffer).map_err(|_| "no random source is available".to_owned())?;
    Ok(URL_SAFE_NO_PAD.encode(buffer))
}

/// Equal without stopping at the first difference, so a guess learns nothing from the time.
pub(crate) fn same(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0_u8, |diff, (x, y)| diff | (x ^ y))
            == 0
}

async fn send(
    ctx: &dyn Fetch,
    method: &str,
    url: &str,
    content_type: Option<&str>,
    body: Option<Vec<u8>>,
) -> Result<HttpResponse, String> {
    let mut headers = vec![("accept".to_owned(), "application/json".to_owned())];
    if let Some(kind) = content_type {
        headers.push(("content-type".to_owned(), kind.to_owned()));
    }
    ctx.fetch(HttpRequest {
        method: method.to_owned(),
        url: url.to_owned(),
        headers,
        body,
    })
    .await
    .map_err(|error| format!("could not reach the authorization server: {error}"))
}

/// A JSON document the server publishes, or `None` when it is not there.
async fn document(ctx: &dyn Fetch, url: &str) -> Option<Value> {
    let response = send(ctx, "GET", url, None, None).await.ok()?;
    if !(200..300).contains(&response.status) {
        return None;
    }
    serde_json::from_slice(&response.body).ok()
}

/// Where an authorization server is reached.
pub(crate) struct Endpoints {
    pub authorization: String,
    pub token: String,
    pub registration: Option<String>,
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key)?.as_str().map(str::to_owned)
}

/// Finds the authorization server of the MCP server at `server_url` (RFC 9728, then RFC 8414 and
/// `OpenID` Connect discovery).
pub(crate) async fn discover(ctx: &dyn Fetch, server_url: &str) -> Result<Endpoints, String> {
    let server =
        Url::parse(server_url).map_err(|_| "the server address is not a URL".to_owned())?;
    let origin = server.origin().ascii_serialization();
    let issuer = document(
        ctx,
        &format!("{origin}/.well-known/oauth-protected-resource"),
    )
    .await
    .and_then(|resource| {
        resource
            .get("authorization_servers")?
            .get(0)?
            .as_str()
            .map(str::to_owned)
    })
    .unwrap_or_else(|| origin.clone());
    let issuer_url = Url::parse(&issuer)
        .map_err(|_| "the authorization server address is not a URL".to_owned())?;
    let base = issuer_url.origin().ascii_serialization();
    let path = issuer_url.path().trim_end_matches('/');
    let candidates = [
        format!("{base}/.well-known/oauth-authorization-server{path}"),
        format!("{base}/.well-known/openid-configuration{path}"),
        format!("{base}{path}/.well-known/openid-configuration"),
    ];
    for url in candidates {
        let Some(meta) = document(ctx, &url).await else {
            continue;
        };
        if let (Some(authorization), Some(token)) = (
            text(&meta, "authorization_endpoint"),
            text(&meta, "token_endpoint"),
        ) {
            return Ok(Endpoints {
                authorization,
                token,
                registration: text(&meta, "registration_endpoint"),
            });
        }
    }
    Err("could not find this server's sign-in endpoints; it may not support OAuth".to_owned())
}

/// Registers Jian as a client of the authorization server (RFC 7591).
pub(crate) async fn register(
    ctx: &dyn Fetch,
    endpoint: &str,
    redirect_uri: &str,
) -> Result<(String, Option<String>), String> {
    let body = json!({
        "client_name": "Jian",
        "redirect_uris": [redirect_uri],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    });
    let response = send(
        ctx,
        "POST",
        endpoint,
        Some("application/json"),
        Some(body.to_string().into_bytes()),
    )
    .await?;
    let answer: Value = serde_json::from_slice(&response.body).unwrap_or(Value::Null);
    match (response.status, text(&answer, "client_id")) {
        (200..=299, Some(id)) => Ok((id, text(&answer, "client_secret"))),
        _ => Err(format!(
            "the authorization server did not register Jian (HTTP {})",
            response.status
        )),
    }
}

/// What a token request gave.
pub(crate) struct Tokens {
    pub access: String,
    pub refresh: Option<String>,
    pub lifetime: u64,
}

/// Asks the token endpoint for tokens. A refusal is told by its OAuth error code only: the
/// description is the server's text and may echo what was sent.
pub(crate) async fn token_request(
    ctx: &dyn Fetch,
    endpoint: &str,
    form: &[(&str, &str)],
) -> Result<Tokens, String> {
    let body = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(form)
        .finish();
    let response = send(
        ctx,
        "POST",
        endpoint,
        Some("application/x-www-form-urlencoded"),
        Some(body.into_bytes()),
    )
    .await?;
    let answer: Value = serde_json::from_slice(&response.body).unwrap_or(Value::Null);
    if !(200..300).contains(&response.status) {
        let code = text(&answer, "error")
            .filter(|code| {
                code.len() <= 40 && code.chars().all(|c| c.is_ascii_lowercase() || c == '_')
            })
            .unwrap_or_else(|| format!("HTTP {}", response.status));
        return Err(format!(
            "the authorization server refused the request: {code}"
        ));
    }
    let access = text(&answer, "access_token")
        .ok_or_else(|| "the authorization server gave no access token".to_owned())?;
    Ok(Tokens {
        access,
        refresh: text(&answer, "refresh_token"),
        lifetime: answer
            .get("expires_in")
            .and_then(Value::as_u64)
            .unwrap_or(DEFAULT_LIFETIME),
    })
}

pub(crate) fn apply(oauth: &mut OAuthState, tokens: Tokens) {
    oauth.access_token = Some(tokens.access);
    // A server that does not rotate the refresh token leaves the old one valid.
    if tokens.refresh.is_some() {
        oauth.refresh_token = tokens.refresh;
    }
    oauth.expires_at = Some(now() + tokens.lifetime);
}

/// An access token to send, refreshed first when it is gone or about to lapse; `credentials` is
/// brought up to date with what the vault holds.
///
/// # Errors
///
/// [`McpError::NeedsLogin`] when nobody has signed in, or the refresh token no longer works.
pub async fn bearer<'a>(
    ctx: &'a AccountContext<'a>,
    credentials: &mut Credentials,
    public_only: bool,
) -> Result<String, McpError> {
    if let Some(token) = fresh(credentials) {
        return Ok(token);
    }
    let can_refresh = credentials
        .oauth
        .as_ref()
        .is_some_and(|oauth| oauth.refresh_token.is_some() && oauth.token_endpoint.is_some());
    if !can_refresh {
        return Err(McpError::NeedsLogin);
    }
    ctx.update_secret(Box::new(move |current: Secret| {
        Box::pin(async move {
            let mut credentials = Credentials::read(&current);
            // Someone else refreshed while this call waited for the lock: nothing to do.
            if fresh(&credentials).is_some() {
                return Ok(current);
            }
            let oauth = credentials
                .oauth
                .as_mut()
                .ok_or_else(|| "invalid_grant: no sign-in".to_owned())?;
            let (Some(endpoint), Some(refresh)) =
                (oauth.token_endpoint.clone(), oauth.refresh_token.clone())
            else {
                return Err("invalid_grant: no refresh token".to_owned());
            };
            let client_id = oauth.client_id.clone().unwrap_or_default();
            let mut form = vec![
                ("grant_type", "refresh_token"),
                ("refresh_token", refresh.as_str()),
                ("client_id", client_id.as_str()),
            ];
            let secret = oauth.client_secret.clone();
            if let Some(secret) = &secret {
                form.push(("client_secret", secret.as_str()));
            }
            let public = PublicOnly(ctx);
            let fetch: &dyn Fetch = if public_only { &public } else { ctx };
            let tokens = token_request(fetch, &endpoint, &form).await?;
            apply(oauth, tokens);
            credentials.seal().map_err(|error| error.to_string())
        })
    }))
    .await
    .map_err(|error| {
        let why = error.to_string();
        if why.contains("invalid_grant") {
            McpError::NeedsLogin
        } else {
            McpError::Transport(why)
        }
    })?;
    *credentials = Credentials::read(&ctx.secret().await?);
    fresh(credentials).ok_or(McpError::NeedsLogin)
}
