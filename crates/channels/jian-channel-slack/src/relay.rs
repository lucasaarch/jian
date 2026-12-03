//! Slack behind the Jian relay: the relay's side of a workspace install through Jian's own Slack
//! app, and the refresh of a rotating bot token. The relay binary registers [`SlackRelay`] under
//! [`KIND`]; the relay owns the routes, the signed state, the handles and the bindings.
//!
//! The app is the relay's [`ProviderApp`](jian_relay::ProviderApp): its `config` is
//! `{"clientId": "…", "appId": "…"}` and its secrets hold [`CLIENT_SECRET`] and
//! [`SIGNING_SECRET`]. No gateway ever sees either. The app's Events API request URL is the
//! relay's `{public_origin}/v1/webhook/slack`.
//!
//! **Proof of access.** Slack gives a code only to the person who approved the install in that
//! workspace, and `oauth.v2.access` answers it with the workspace (`team`) and that person
//! (`authed_user`). The workspace is bound only when both are there; a code Slack refuses proves
//! nothing.
//!
//! **Events.** [`Provider::verify_webhook`] checks `X-Slack-Signature` with the signing secret
//! and the request's timestamp against the relay's clock, answers the URL verification itself,
//! and sends this app's events to whoever is bound to their `team_id`; an uninstall or a revoked
//! bot token ends the bindings instead (see `webhook`).

mod webhook;

use std::time::{SystemTime, UNIX_EPOCH};

use jian_protocol::relay::ProviderId;
use jian_protocol::relay::connect::External;
use jian_protocol::relay::token::TokenPair;
use jian_relay::{
    BoxFuture, Exchange, ExchangeRequest, Provider, ProviderCtx, RelayError, Secret, StartRequest,
    Webhook, WebhookOutcome,
};
use serde::Deserialize;
use serde_json::json;
use url::Url;

use crate::KIND;
use crate::oauth::{BOT_SCOPES, OAUTH_AUTHORIZE, valid_workspace_id};

/// The key of the app's client id in [`ProviderApp::config`](jian_relay::ProviderApp).
pub const CLIENT_ID: &str = "clientId";
/// The name of the app's client secret in [`ProviderApp::secrets`](jian_relay::ProviderApp).
pub const CLIENT_SECRET: &str = "clientSecret";
/// The key of the app's id (`A…`) in [`ProviderApp::config`](jian_relay::ProviderApp): an event
/// is believed only when its `api_app_id` is this one.
pub const APP_ID: &str = "appId";
/// The name of the app's signing secret, which Slack signs every request with, in
/// [`ProviderApp::secrets`](jian_relay::ProviderApp).
pub const SIGNING_SECRET: &str = "signingSecret";

/// The longest code the relay forwards, in bytes.
const CODE_MAX: usize = 2048;

/// Slack as a relay provider. It keeps no state: every call reads the app from the context.
#[derive(Debug, Clone)]
pub struct SlackRelay {
    api_base: String,
}

impl Default for SlackRelay {
    fn default() -> Self {
        Self::new()
    }
}

impl SlackRelay {
    /// Slack's own Web API.
    pub fn new() -> Self {
        Self {
            api_base: "https://slack.com/api".to_owned(),
        }
    }

    /// Another Web API base, such as a test server's, with no trailing slash. The authorize page
    /// is Slack's, which only a browser opens.
    #[must_use]
    pub fn with_api_base(mut self, api_base: impl Into<String>) -> Self {
        self.api_base = api_base.into();
        self
    }

    /// Calls `oauth.v2.access` with the app's credentials. Slack answers a refusal with HTTP 200
    /// and `ok: false`, so only a transport or HTTP failure is an error here.
    async fn access(
        &self,
        ctx: &ProviderCtx<'_>,
        form: &[(&str, &str)],
    ) -> Result<Answer, RelayError> {
        let (client_id, client_secret) = client(ctx)?;
        let response = ctx
            .http
            .post(format!("{}/oauth.v2.access", self.api_base))
            .basic_auth(client_id, Some(client_secret))
            .form(form)
            .send()
            .await
            .map_err(|_| failed("Slack did not answer"))?;
        if !response.status().is_success() {
            return Err(failed(format!("Slack answered HTTP {}", response.status())));
        }
        response
            .json()
            .await
            .map_err(|_| failed("Slack's answer is not what oauth.v2.access returns"))
    }
}

/// What `oauth.v2.access` answers. No `Debug`: it holds tokens.
#[derive(Deserialize)]
struct Answer {
    ok: bool,
    error: Option<String>,
    access_token: Option<String>,
    refresh_token: Option<String>,
    /// Seconds, when the app rotates its tokens.
    expires_in: Option<i64>,
    bot_user_id: Option<String>,
    app_id: Option<String>,
    team: Option<Team>,
    authed_user: Option<AuthedUser>,
}

#[derive(Deserialize)]
struct Team {
    id: String,
    name: Option<String>,
}

#[derive(Deserialize)]
struct AuthedUser {
    id: String,
}

impl Answer {
    /// The bot token, when it is one: `xoxb-`, or `xoxe.xoxb-` once token rotation is on.
    fn bot_token(&self) -> Option<&str> {
        self.access_token
            .as_deref()
            .filter(|token| token.starts_with("xoxb-") || token.starts_with("xoxe.xoxb-"))
            .filter(|token| token.len() <= 512)
    }

    fn pair(&self, access: &str) -> TokenPair {
        TokenPair {
            access_token: access.to_owned(),
            refresh_token: self.refresh_token.clone(),
            expires_at: self.expires_in.map(|seconds| now() + seconds),
        }
    }
}

impl Provider for SlackRelay {
    fn authorize_url(
        &self,
        ctx: &ProviderCtx<'_>,
        request: &StartRequest<'_>,
    ) -> Result<String, RelayError> {
        let (client_id, _) = client(ctx)?;
        let mut url = Url::parse(OAUTH_AUTHORIZE)
            .map_err(|_| failed("the authorize address is not a URL"))?;
        url.query_pairs_mut()
            .append_pair("client_id", client_id)
            .append_pair("scope", BOT_SCOPES)
            .append_pair("redirect_uri", request.redirect_uri)
            .append_pair("state", request.state);
        Ok(url.into())
    }

    fn exchange<'a>(
        &'a self,
        ctx: &'a ProviderCtx<'a>,
        request: ExchangeRequest<'a>,
    ) -> BoxFuture<'a, Result<Exchange, RelayError>> {
        Box::pin(async move {
            // No code is an install the person cancelled: Slack sends `error` instead.
            let code = request
                .query
                .iter()
                .find(|(name, _)| name == "code")
                .map(|(_, value)| value.as_str())
                .filter(|code| !code.is_empty() && code.len() <= CODE_MAX)
                .ok_or(RelayError::AccessNotProven)?;
            let answer = self
                .access(
                    ctx,
                    &[("code", code), ("redirect_uri", request.redirect_uri)],
                )
                .await?;
            if !answer.ok {
                return Err(match answer.error.as_deref() {
                    Some("invalid_code" | "code_already_used" | "code_expired") => {
                        RelayError::AccessNotProven
                    }
                    other => failed(error_code(other)),
                });
            }
            let team = answer
                .team
                .as_ref()
                .filter(|team| valid_workspace_id(&team.id, b"TE"))
                .ok_or(RelayError::AccessNotProven)?;
            // The person who approved the install, in that workspace.
            answer
                .authed_user
                .as_ref()
                .filter(|person| valid_workspace_id(&person.id, b"UW"))
                .ok_or(RelayError::AccessNotProven)?;
            let token = answer
                .bot_token()
                .ok_or_else(|| failed("Slack did not return a bot token"))?;
            let bot_user_id = answer
                .bot_user_id
                .as_deref()
                .filter(|id| valid_workspace_id(id, b"U"))
                .ok_or_else(|| failed("Slack did not return the bot's user"))?;
            Ok(Exchange {
                tokens: Some(answer.pair(token)),
                external: External {
                    id: team.id.clone(),
                    label: team.name.clone(),
                    data: json!({ "botUserId": bot_user_id, "appId": answer.app_id }),
                },
            })
        })
    }

    fn refresh<'a>(
        &'a self,
        ctx: &'a ProviderCtx<'a>,
        refresh_token: &'a Secret,
    ) -> BoxFuture<'a, Result<TokenPair, RelayError>> {
        Box::pin(async move {
            let answer = self
                .access(
                    ctx,
                    &[
                        ("grant_type", "refresh_token"),
                        ("refresh_token", refresh_token.expose()),
                    ],
                )
                .await?;
            if !answer.ok {
                return Err(match answer.error.as_deref() {
                    Some("invalid_refresh_token" | "invalid_grant" | "token_revoked") => {
                        RelayError::RefreshInvalid
                    }
                    other => failed(error_code(other)),
                });
            }
            let token = answer
                .bot_token()
                .ok_or_else(|| failed("Slack did not return a bot token"))?;
            Ok(answer.pair(token))
        })
    }

    fn verify_webhook(
        &self,
        ctx: &ProviderCtx<'_>,
        webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        webhook::outcome(ctx, webhook)
    }
}

/// The app's client id and secret.
fn client<'a>(ctx: &'a ProviderCtx<'a>) -> Result<(&'a str, &'a str), RelayError> {
    let id = ctx.app.config[CLIENT_ID]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| failed("the relay's Slack app has no client id"))?;
    let secret = ctx
        .app
        .secrets
        .get(CLIENT_SECRET)
        .map(Secret::expose)
        .ok_or_else(|| failed("the relay's Slack app has no client secret"))?;
    Ok((id, secret))
}

/// Slack's error code, when it looks like one: anything else could echo what was sent.
fn error_code(code: Option<&str>) -> String {
    code.filter(|code| {
        code.len() <= 40 && code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
    })
    .map_or_else(
        || "Slack refused without a readable reason".to_owned(),
        |code| format!("Slack refused: {code}"),
    )
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

fn failed(reason: impl Into<String>) -> RelayError {
    RelayError::Provider {
        provider: provider_id(),
        reason: reason.into(),
    }
}

#[allow(clippy::expect_used, reason = "`slack` is a valid provider id")]
fn provider_id() -> ProviderId {
    ProviderId::try_from(KIND).expect("`slack` is a valid provider id")
}
