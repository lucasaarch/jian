//! The pieces of OAuth 2 with PKCE that the connect flow (`connect`) and every call share, and
//! the access token that every call asks for.
//!
//! Linear has no dynamic client registration. An account signs in with Jian's own application,
//! which the relay holds, or with one the owner made in Linear and gave the client id (and secret,
//! optionally) of. Whose it was is kept in the vault secret ([`OAuthApp`]), and decides who
//! renews: the relay for Jian's (only it has the secret), the token endpoint for the owner's.
//!
//! # Concurrency
//!
//! Linear rotates the refresh token, so two refreshes at once would make the second fail with a
//! token the first already spent. [`bearer`] therefore refreshes inside
//! [`AccountContext::update_secret`], which the host serialises per secret: whoever gets the lock
//! first refreshes, and the others, when their turn comes, find the fresh token already stored
//! and use it. N calls that all find the token lapsed make one request to the token endpoint.
//! A refresh that fails is told, and the stored secret is left as it was.

use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_plugin_api::{AccountContext, HostError, HttpRequest, HttpResponse, PluginError, Secret};
use jian_protocol::relay::token::{RefreshBody, TokenPair};
use jian_protocol::relay::{ProviderId, token_refresh_path};
use serde_json::{Value, json};

use crate::LINEAR_ID;
use crate::config::{Config, Credentials, OAuthApp};
use crate::error::LinearError;

/// A token with less than this left (seconds) is renewed, so one about to lapse does not fail a
/// request on the way.
pub const RENEW_BEFORE: i64 = 120;

/// How long a token lives when Linear does not say: a token without `expires_in` is one of the
/// old long-lived kind.
const DEFAULT_LIFETIME: i64 = 30 * 24 * 3600;

/// What the sign-in asks for. `app:assignable` and `app:mentionable` only make sense with
/// `actor=app`.
pub(crate) const SCOPES: &str = "read,write,issues:create,comments:create";
pub(crate) const APP_SCOPES: &str = "app:assignable,app:mentionable";

/// Now, in Unix seconds.
#[must_use]
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

/// Linear as the relay names it.
#[allow(clippy::expect_used, reason = "`linear` is a valid provider id")]
pub(crate) fn relay_provider() -> ProviderId {
    ProviderId::try_from(LINEAR_ID).expect("`linear` is a valid provider id")
}

pub(crate) fn random(bytes: usize) -> Result<String, LinearError> {
    let mut buffer = vec![0_u8; bytes];
    getrandom::fill(&mut buffer)
        .map_err(|_| LinearError::Login("no random source is available".to_owned()))?;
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

/// What a token request gave.
pub(crate) struct Tokens {
    pub(crate) access: String,
    pub(crate) refresh: Option<String>,
    /// Seconds.
    pub(crate) lifetime: i64,
}

/// The request that asks the token endpoint for tokens.
pub(crate) fn token_http(config: &Config, form: &[(&str, &str)]) -> HttpRequest {
    let body = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(form)
        .finish();
    HttpRequest {
        method: "POST".to_owned(),
        url: format!("{}/oauth/token", config.api_base),
        headers: vec![
            ("accept".to_owned(), "application/json".to_owned()),
            (
                "content-type".to_owned(),
                "application/x-www-form-urlencoded".to_owned(),
            ),
        ],
        body: Some(body.into_bytes()),
    }
}

/// Reads the token endpoint's answer. A refusal is told by its OAuth error code only: the
/// description is Linear's text and may echo what was sent.
pub(crate) fn read_tokens(response: &HttpResponse) -> Result<Tokens, LinearError> {
    let answer: Value = serde_json::from_slice(&response.body).unwrap_or(Value::Null);
    if !(200..300).contains(&response.status) {
        let code = answer["error"]
            .as_str()
            .filter(|c| c.len() <= 40 && c.chars().all(|c| c.is_ascii_lowercase() || c == '_'))
            .map_or_else(|| format!("HTTP {}", response.status), str::to_owned);
        return Err(LinearError::Login(code));
    }
    let access = answer["access_token"]
        .as_str()
        .ok_or_else(|| LinearError::Login("Linear gave no access token".to_owned()))?;
    Ok(Tokens {
        access: access.to_owned(),
        refresh: answer["refresh_token"].as_str().map(str::to_owned),
        lifetime: answer["expires_in"].as_i64().unwrap_or(DEFAULT_LIFETIME),
    })
}

async fn token_request<'a>(
    ctx: &'a AccountContext<'a>,
    config: &Config,
    form: &[(&str, &str)],
) -> Result<Tokens, LinearError> {
    let response = ctx
        .http(token_http(config, form))
        .await
        .map_err(|error| LinearError::Transport(error.to_string()))?;
    read_tokens(&response)
}

/// Renews through the relay, which holds the application's secret. The relay's refusal of the
/// refresh token reads as Linear's `invalid_grant`, so the account is told to sign in again.
async fn relay_refresh<'a>(
    ctx: &'a AccountContext<'a>,
    refresh_token: &str,
) -> Result<Tokens, LinearError> {
    let answer = ctx
        .relay(jian_plugin_api::RelayCall {
            path: token_refresh_path(&relay_provider()),
            body: json!(RefreshBody {
                refresh_token: refresh_token.to_owned(),
            }),
        })
        .await
        .map_err(|error| match error {
            PluginError::Host(HostError::RelayRefused { code, .. })
                if code == "refresh_invalid" =>
            {
                LinearError::Login("invalid_grant".to_owned())
            }
            other => LinearError::Transport(other.to_string()),
        })?;
    let pair: TokenPair = serde_json::from_value(answer)
        .map_err(|_| LinearError::Transport("the relay's answer is unreadable".to_owned()))?;
    Ok(Tokens {
        access: pair.access_token,
        refresh: pair.refresh_token,
        lifetime: pair
            .expires_at
            .map_or(DEFAULT_LIFETIME, |end| end.saturating_sub(now())),
    })
}

pub(crate) fn apply(credentials: &mut Credentials, tokens: Tokens) {
    credentials.access_token = Some(tokens.access);
    // A response without a new refresh token leaves the old one valid.
    if tokens.refresh.is_some() {
        credentials.refresh_token = tokens.refresh;
    }
    credentials.expires_at = Some(now() + tokens.lifetime);
}

fn usable<'c>(credentials: &'c Credentials, stale: Option<&str>) -> Option<&'c str> {
    credentials
        .fresh(now(), RENEW_BEFORE)
        .filter(|token| Some(*token) != stale)
}

/// The access token to call Linear with now. `stale` is a token Linear just refused (a 401): it
/// is not reused, unless someone already replaced it.
///
/// # Errors
///
/// [`LinearError::NeedsLogin`] when nobody has signed in or the refresh token no longer works;
/// the stored secret is untouched when a refresh fails.
pub async fn bearer<'a>(
    ctx: &'a AccountContext<'a>,
    config: &Config,
    stale: Option<&str>,
) -> Result<Secret, LinearError> {
    let credentials = Credentials::read(&ctx.secret().await?)?;
    if let Some(token) = usable(&credentials, stale) {
        return Ok(Secret::new(token));
    }
    if credentials.refresh_token.is_none() {
        return Err(LinearError::NeedsLogin);
    }
    let config = config.clone();
    let refused = stale.map(str::to_owned);
    ctx.update_secret(Box::new(move |current: Secret| {
        Box::pin(async move {
            let mut credentials = Credentials::read(&current).map_err(|e| e.to_string())?;
            // Another call refreshed while this one waited for the lock.
            if usable(&credentials, refused.as_deref()).is_some() {
                return Ok(current);
            }
            let Some(refresh) = credentials.refresh_token.clone() else {
                return Err("needs login".to_owned());
            };
            let tokens = match credentials.app {
                OAuthApp::Relay => relay_refresh(ctx, &refresh).await,
                OAuthApp::Own => {
                    let client_id = credentials.client_id.clone();
                    let mut form = vec![
                        ("grant_type", "refresh_token"),
                        ("refresh_token", refresh.as_str()),
                        ("client_id", client_id.as_str()),
                    ];
                    let secret = credentials.client_secret.clone();
                    if let Some(secret) = &secret {
                        form.push(("client_secret", secret.as_str()));
                    }
                    token_request(ctx, &config, &form).await
                }
            }
            .map_err(|e| e.to_string())?;
            apply(&mut credentials, tokens);
            credentials.seal().map_err(|e| e.to_string())
        })
    }))
    .await
    .map_err(|error| {
        let why = error.to_string();
        if why.contains("invalid_grant") || why.contains("needs login") {
            LinearError::NeedsLogin
        } else {
            LinearError::Login(why)
        }
    })?;
    let credentials = Credentials::read(&ctx.secret().await?)?;
    credentials
        .access_token
        .as_deref()
        .filter(|token| Some(*token) != stale)
        .map(Secret::new)
        .ok_or(LinearError::NeedsLogin)
}
