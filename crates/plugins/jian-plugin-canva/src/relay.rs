//! Canva OAuth code exchange and refresh on the Jian relay.
//!
//! The relay app holds Canva's client credentials. The user's access and rotating refresh tokens
//! are returned to the gateway, which stores them in its vault.

use jian_protocol::relay::ProviderId;
use jian_protocol::relay::connect::External;
use jian_protocol::relay::token::TokenPair;
use jian_relay::{
    BoxFuture, Exchange, ExchangeRequest, Provider, ProviderCtx, RelayError, Secret, StartRequest,
    Webhook, WebhookOutcome,
};
use serde_json::Value;
use url::Url;

/// The key of Canva's OAuth client ID in the relay app config.
pub const CLIENT_ID: &str = "clientId";
/// The key of Canva's OAuth client secret in the relay app secrets.
pub const CLIENT_SECRET: &str = "clientSecret";

const AUTHORIZE_URL: &str = "https://www.canva.com/api/oauth/authorize";
const API_BASE: &str = "https://api.canva.com/rest/v1";
const TOKEN_URL: &str = "https://api.canva.com/rest/v1/oauth/token";
const SCOPES: &str = "design:meta:read design:content:read";

/// Canva Connect as a stateless Jian relay provider.
#[derive(Debug, Default)]
pub struct CanvaRelay;

impl Provider for CanvaRelay {
    fn authorize_url(
        &self,
        ctx: &ProviderCtx<'_>,
        request: &StartRequest<'_>,
    ) -> Result<String, RelayError> {
        let client_id = client_id(ctx)?;
        let scopes = request
            .params
            .and_then(|params| params["scope"].as_str())
            .unwrap_or(SCOPES);
        let mut url = Url::parse(AUTHORIZE_URL)
            .map_err(|_| failed("Canva's authorization address is invalid"))?;
        url.query_pairs_mut()
            .append_pair("client_id", client_id)
            .append_pair("response_type", "code")
            .append_pair("redirect_uri", request.redirect_uri)
            .append_pair("scope", scopes)
            .append_pair("state", request.state)
            .append_pair("code_challenge", request.code_challenge)
            .append_pair("code_challenge_method", "S256");
        Ok(url.into())
    }

    fn exchange<'a>(
        &'a self,
        ctx: &'a ProviderCtx<'a>,
        request: ExchangeRequest<'a>,
    ) -> BoxFuture<'a, Result<Exchange, RelayError>> {
        Box::pin(async move {
            let code = request
                .query
                .iter()
                .find(|(name, _)| name == "code")
                .map(|(_, value)| value.as_str())
                .filter(|code| !code.is_empty() && code.len() <= 2048)
                .ok_or(RelayError::AccessNotProven)?;
            let (client_id, client_secret) = client(ctx)?;
            let response = ctx
                .http
                .post(TOKEN_URL)
                .basic_auth(client_id, Some(client_secret))
                .header("accept", "application/json")
                .form(&[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("code_verifier", request.code_verifier),
                    ("redirect_uri", request.redirect_uri),
                ])
                .send()
                .await
                .map_err(|_| failed("Canva's token endpoint did not answer"))?;
            let status = response.status();
            let token: Value = response
                .json()
                .await
                .map_err(|_| failed("Canva returned an unreadable token"))?;
            if !status.is_success() {
                return Err(RelayError::AccessNotProven);
            }
            let access = token["access_token"]
                .as_str()
                .filter(|value| !value.is_empty())
                .ok_or(RelayError::AccessNotProven)?;
            let response = ctx
                .http
                .get(format!("{API_BASE}/users/me"))
                .bearer_auth(access)
                .send()
                .await
                .map_err(|_| failed("Canva's user endpoint did not answer"))?;
            if !response.status().is_success() {
                return Err(RelayError::AccessNotProven);
            }
            let user: Value = response
                .json()
                .await
                .map_err(|_| failed("Canva returned unreadable user details"))?;
            let user_id = user["team_user"]["user_id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .ok_or(RelayError::AccessNotProven)?;
            let team_id = user["team_user"]["team_id"].as_str();
            let expires_at = token["expires_in"]
                .as_i64()
                .map(|seconds| ctx.now.saturating_add(seconds));
            Ok(Exchange {
                tokens: Some(TokenPair {
                    access_token: access.to_owned(),
                    refresh_token: token["refresh_token"].as_str().map(str::to_owned),
                    expires_at,
                }),
                external: External {
                    id: user_id.to_owned(),
                    label: None,
                    data: serde_json::json!({"teamId": team_id}),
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
            let (client_id, client_secret) = client(ctx)?;
            let response = ctx
                .http
                .post(TOKEN_URL)
                .basic_auth(client_id, Some(client_secret))
                .header("accept", "application/json")
                .form(&[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", refresh_token.expose()),
                ])
                .send()
                .await
                .map_err(|_| failed("Canva's token endpoint did not answer"))?;
            let status = response.status();
            let token: Value = response
                .json()
                .await
                .map_err(|_| failed("Canva returned an unreadable refresh response"))?;
            if status.as_u16() == 400 || status.as_u16() == 401 {
                return Err(RelayError::RefreshInvalid);
            }
            if !status.is_success() {
                return Err(failed("Canva refused to refresh the authorization"));
            }
            let access = token["access_token"]
                .as_str()
                .filter(|value| !value.is_empty())
                .ok_or(RelayError::RefreshInvalid)?;
            let refresh = token["refresh_token"].as_str().map(str::to_owned);
            Ok(TokenPair {
                access_token: access.to_owned(),
                refresh_token: refresh,
                expires_at: token["expires_in"]
                    .as_i64()
                    .map(|seconds| ctx.now.saturating_add(seconds)),
            })
        })
    }

    fn verify_webhook(
        &self,
        _ctx: &ProviderCtx<'_>,
        _webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        Err(RelayError::Unsupported {
            operation: "Canva webhooks",
        })
    }
}

fn client_id<'a>(ctx: &'a ProviderCtx<'a>) -> Result<&'a str, RelayError> {
    ctx.app.config[CLIENT_ID]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| failed("the relay's Canva app has no client id"))
}

fn client<'a>(ctx: &'a ProviderCtx<'a>) -> Result<(&'a str, &'a str), RelayError> {
    let id = client_id(ctx)?;
    let secret = ctx
        .app
        .secrets
        .get(CLIENT_SECRET)
        .map(Secret::expose)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| failed("the relay's Canva app has no client secret"))?;
    Ok((id, secret))
}

fn failed(reason: &'static str) -> RelayError {
    match ProviderId::try_from("canva".to_owned()) {
        Ok(provider) => RelayError::Provider {
            provider,
            reason: reason.to_owned(),
        },
        Err(_) => RelayError::Unsupported { operation: reason },
    }
}
