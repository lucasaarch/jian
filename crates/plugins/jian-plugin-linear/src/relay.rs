//! Linear behind the Jian relay: the relay's side of a sign-in through Jian's own OAuth
//! application, and the refresh of its tokens. The relay binary registers [`LinearRelay`] under
//! [`LINEAR_ID`]; the relay owns the routes, the signed state, the handles and the bindings.
//!
//! The application is the relay's [`ProviderApp`](jian_relay::ProviderApp): its `config` is
//! `{"clientId": "…"}` and its secrets hold [`CLIENT_SECRET`] and [`WEBHOOK_SECRET`]. No gateway
//! ever sees either. The application's webhook URL is the relay's
//! `{public_origin}/v1/webhook/linear`.
//!
//! **Proof of access.** Linear gives a code only to a person signed in to the organization they
//! approve the application for. The relay swaps that code, then asks Linear, with the token it
//! got, which organization the token is for: that organization, and no other, is what gets bound.
//! A code Linear refuses, or a token that cannot name its organization, proves nothing.
//!
//! Linear's PKCE is end to end: the authorize URL carries the gateway's challenge and the swap
//! carries its verifier, on top of the relay's own check of the verifier.
//!
//! **Deliveries.** [`Provider::verify_webhook`] checks `Linear-Signature` with the webhook secret
//! and the signed `webhookTimestamp` against the relay's clock, then sends a delivery to whoever
//! is bound to its `organizationId`; a revoked grant ends the bindings instead (see `webhook`).

mod webhook;

pub use webhook::{TIMESTAMP_WINDOW_MS, sign};

use jian_plugin_api::HttpResponse;
use jian_protocol::relay::ProviderId;
use jian_protocol::relay::connect::External;
use jian_protocol::relay::token::TokenPair;
use jian_relay::{
    BoxFuture, Exchange, ExchangeRequest, Provider, ProviderCtx, RelayError, Secret, StartRequest,
    Webhook, WebhookOutcome,
};
use serde_json::{Value, json};
use url::Url;

use crate::LINEAR_ID;
use crate::config::{DEFAULT_API_BASE, DEFAULT_AUTH_BASE};
use crate::error::LinearError;
use crate::ids::id as plain_id;
use crate::oauth::{APP_SCOPES, SCOPES, Tokens, now, read_tokens};

/// The key of the application's client id in [`ProviderApp::config`](jian_relay::ProviderApp).
pub const CLIENT_ID: &str = "clientId";
/// The name of the application's client secret in
/// [`ProviderApp::secrets`](jian_relay::ProviderApp).
pub const CLIENT_SECRET: &str = "clientSecret";
/// The name of the application's webhook secret, which Linear signs every delivery with, in
/// [`ProviderApp::secrets`](jian_relay::ProviderApp).
pub const WEBHOOK_SECRET: &str = "webhookSecret";

/// The longest code the relay forwards, in bytes.
const CODE_MAX: usize = 2048;

/// Linear as a relay provider. It keeps no state: every call reads the app from the context.
#[derive(Debug, Clone)]
pub struct LinearRelay {
    api_base: String,
    auth_base: String,
}

impl Default for LinearRelay {
    fn default() -> Self {
        Self::new()
    }
}

impl LinearRelay {
    /// Linear's own addresses.
    pub fn new() -> Self {
        Self {
            api_base: DEFAULT_API_BASE.to_owned(),
            auth_base: DEFAULT_AUTH_BASE.to_owned(),
        }
    }

    /// Other addresses for the API (token endpoint and GraphQL) and the authorize page, such as a
    /// test server's. Given with no trailing slash.
    #[must_use]
    pub fn with_bases(mut self, api_base: impl Into<String>, auth_base: impl Into<String>) -> Self {
        self.api_base = api_base.into();
        self.auth_base = auth_base.into();
        self
    }

    /// Asks the token endpoint. Linear's refusal arrives as [`LinearError::Login`] with its OAuth
    /// error code.
    async fn token(
        &self,
        ctx: &ProviderCtx<'_>,
        form: &[(&str, &str)],
    ) -> Result<Tokens, LinearError> {
        let response = ctx
            .http
            .post(format!("{}/oauth/token", self.api_base))
            .header("accept", "application/json")
            .form(form)
            .send()
            .await
            .map_err(|_| LinearError::Transport("the token endpoint did not answer".to_owned()))?;
        let status = response.status().as_u16();
        let body = response
            .bytes()
            .await
            .map_err(|_| LinearError::Transport("the token answer was cut".to_owned()))?;
        read_tokens(&HttpResponse {
            status,
            headers: Vec::new(),
            body: body.to_vec(),
        })
    }

    /// The organization `token` is for, as (id, name, url key); `None` when Linear will not say.
    async fn organization(
        &self,
        ctx: &ProviderCtx<'_>,
        token: &str,
    ) -> Result<Option<External>, RelayError> {
        let response = ctx
            .http
            .post(format!("{}/graphql", self.api_base))
            .bearer_auth(token)
            .json(&json!({ "query": "query { organization { id name urlKey } }" }))
            .send()
            .await
            .map_err(|_| failed("Linear's API did not answer"))?;
        if !response.status().is_success() {
            return Ok(None);
        }
        let body: Value = response.json().await.unwrap_or(Value::Null);
        let organization = &body["data"]["organization"];
        Ok(organization["id"]
            .as_str()
            .and_then(plain_id)
            .map(|id| External {
                id: id.to_owned(),
                label: organization["name"].as_str().map(str::to_owned),
                data: json!({ "urlKey": organization["urlKey"].as_str() }),
            }))
    }
}

impl Provider for LinearRelay {
    fn authorize_url(
        &self,
        ctx: &ProviderCtx<'_>,
        request: &StartRequest<'_>,
    ) -> Result<String, RelayError> {
        let (client_id, _) = client(ctx)?;
        // `actorApp` makes the agent an app in Linear, assignable and mentionable, instead of
        // acting as the person who signed in.
        let actor_app = request
            .params
            .and_then(|params| params["actorApp"].as_bool())
            .unwrap_or(false);
        let scope = if actor_app {
            format!("{SCOPES},{APP_SCOPES}")
        } else {
            SCOPES.to_owned()
        };
        let mut url = Url::parse(&format!("{}/oauth/authorize", self.auth_base))
            .map_err(|_| failed("the authorize address is not a URL"))?;
        {
            let mut query = url.query_pairs_mut();
            query
                .append_pair("response_type", "code")
                .append_pair("client_id", client_id)
                .append_pair("redirect_uri", request.redirect_uri)
                .append_pair("scope", &scope)
                .append_pair("state", request.state)
                .append_pair("code_challenge", request.code_challenge)
                .append_pair("code_challenge_method", "S256");
            if actor_app {
                query.append_pair("actor", "app");
            }
        }
        Ok(url.into())
    }

    fn exchange<'a>(
        &'a self,
        ctx: &'a ProviderCtx<'a>,
        request: ExchangeRequest<'a>,
    ) -> BoxFuture<'a, Result<Exchange, RelayError>> {
        Box::pin(async move {
            // No code is a sign-in the person declined: Linear sends `error` instead.
            let code = request
                .query
                .iter()
                .find(|(name, _)| name == "code")
                .map(|(_, value)| value.as_str())
                .filter(|code| !code.is_empty() && code.len() <= CODE_MAX)
                .ok_or(RelayError::AccessNotProven)?;
            let (client_id, client_secret) = client(ctx)?;
            let tokens = self
                .token(
                    ctx,
                    &[
                        ("grant_type", "authorization_code"),
                        ("code", code),
                        ("redirect_uri", request.redirect_uri),
                        ("client_id", client_id),
                        ("client_secret", client_secret),
                        ("code_verifier", request.code_verifier),
                    ],
                )
                .await
                .map_err(|error| refusal_as(error, RelayError::AccessNotProven))?;
            let external = self
                .organization(ctx, &tokens.access)
                .await?
                .ok_or(RelayError::AccessNotProven)?;
            Ok(Exchange {
                tokens: Some(pair(tokens)),
                external,
            })
        })
    }

    fn refresh<'a>(
        &'a self,
        ctx: &'a ProviderCtx<'a>,
        refresh_token: &'a Secret,
    ) -> BoxFuture<'a, Result<TokenPair, RelayError>> {
        Box::pin(async move {
            let (client_id, client_secret) = client(ctx)?;
            let tokens = self
                .token(
                    ctx,
                    &[
                        ("grant_type", "refresh_token"),
                        ("refresh_token", refresh_token.expose()),
                        ("client_id", client_id),
                        ("client_secret", client_secret),
                    ],
                )
                .await
                .map_err(|error| refusal_as(error, RelayError::RefreshInvalid))?;
            Ok(pair(tokens))
        })
    }

    fn verify_webhook(
        &self,
        ctx: &ProviderCtx<'_>,
        webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        webhook::outcome(ctx, webhook)
    }

    fn webhook_headers(&self) -> &'static [&'static str] {
        webhook::HEADERS
    }
}

/// The application's client id and secret.
fn client<'a>(ctx: &'a ProviderCtx<'a>) -> Result<(&'a str, &'a str), RelayError> {
    let id = ctx.app.config[CLIENT_ID]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| failed("the relay's Linear app has no client id"))?;
    let secret = ctx
        .app
        .secrets
        .get(CLIENT_SECRET)
        .map(Secret::expose)
        .ok_or_else(|| failed("the relay's Linear app has no client secret"))?;
    Ok((id, secret))
}

/// `invalid_grant` is Linear saying the code or the refresh token is not good: `refused` then.
/// Anything else is Linear or the app failing, which says nothing about the person.
fn refusal_as(error: LinearError, refused: RelayError) -> RelayError {
    match error {
        LinearError::Login(code) if code == "invalid_grant" => refused,
        other => failed(other.to_string()),
    }
}

fn pair(tokens: Tokens) -> TokenPair {
    TokenPair {
        access_token: tokens.access,
        refresh_token: tokens.refresh,
        expires_at: Some(now() + tokens.lifetime),
    }
}

fn failed(reason: impl Into<String>) -> RelayError {
    RelayError::Provider {
        provider: provider_id(),
        reason: reason.into(),
    }
}

#[allow(clippy::expect_used, reason = "`linear` is a valid provider id")]
fn provider_id() -> ProviderId {
    ProviderId::try_from(LINEAR_ID).expect("`linear` is a valid provider id")
}
