//! `ClickUp`'s OAuth code exchange on the Jian relay. `ClickUp` does not document provider-side
//! PKCE; the relay still checks its own signed challenge before this adapter sees the code.

use jian_protocol::relay::connect::External;
use jian_protocol::relay::token::TokenPair;
use jian_relay::{
    BoxFuture, Exchange, ExchangeRequest, Provider, ProviderCtx, RelayError, StartRequest, Webhook,
    WebhookOutcome,
};
use serde_json::Value;
use url::Url;

/// The relay app's `ClickUp` client id key in `ProviderApp::config`.
pub const CLIENT_ID: &str = "clientId";
/// The relay app's `ClickUp` client secret key in `ProviderApp::secrets`.
pub const CLIENT_SECRET: &str = "clientSecret";
const API_BASE: &str = "https://api.clickup.com/api/v2";

/// `ClickUp` behind the relay. It holds no token or state between calls.
#[derive(Debug, Default)]
pub struct ClickUpRelay;

impl Provider for ClickUpRelay {
    fn authorize_url(
        &self,
        ctx: &ProviderCtx<'_>,
        request: &StartRequest<'_>,
    ) -> Result<String, RelayError> {
        let client_id = ctx.app.config[CLIENT_ID]
            .as_str()
            .filter(|value| !value.is_empty())
            .ok_or_else(|| failed("ClickUp's client id is missing"))?;
        let mut url = Url::parse("https://app.clickup.com/api")
            .map_err(|_| failed("ClickUp's authorization address is invalid"))?;
        url.query_pairs_mut()
            .append_pair("client_id", client_id)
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
            let code = request
                .query
                .iter()
                .find(|(name, _)| name == "code")
                .map(|(_, value)| value.as_str())
                .filter(|code| !code.is_empty() && code.len() <= 2048)
                .ok_or(RelayError::AccessNotProven)?;
            let client_id = ctx.app.config[CLIENT_ID]
                .as_str()
                .filter(|value| !value.is_empty())
                .ok_or_else(|| failed("ClickUp's client id is missing"))?;
            let client_secret = ctx.app.secrets[CLIENT_SECRET].expose();
            let response = ctx
                .http
                .post(format!("{API_BASE}/oauth/token"))
                .form(&[
                    ("client_id", client_id),
                    ("client_secret", client_secret),
                    ("code", code),
                ])
                .send()
                .await
                .map_err(|_| failed("ClickUp's token endpoint did not answer"))?;
            if !response.status().is_success() {
                return Err(RelayError::AccessNotProven);
            }
            let token: Value = response
                .json()
                .await
                .map_err(|_| failed("ClickUp returned an unreadable token"))?;
            let access = token["access_token"]
                .as_str()
                .filter(|value| !value.is_empty())
                .ok_or(RelayError::AccessNotProven)?;

            let response = ctx
                .http
                .get(format!("{API_BASE}/user"))
                .bearer_auth(access)
                .send()
                .await
                .map_err(|_| failed("ClickUp's user endpoint did not answer"))?;
            if !response.status().is_success() {
                return Err(RelayError::AccessNotProven);
            }
            let user: Value = response
                .json()
                .await
                .map_err(|_| failed("ClickUp returned an unreadable user"))?;
            let user = &user["user"];
            let id = user["id"]
                .as_u64()
                .map(|id| id.to_string())
                .or_else(|| user["id"].as_str().map(str::to_owned))
                .filter(|id| !id.is_empty())
                .ok_or(RelayError::AccessNotProven)?;
            let label = user["username"]
                .as_str()
                .or_else(|| user["email"].as_str())
                .map(str::to_owned);
            Ok(Exchange {
                tokens: Some(TokenPair {
                    access_token: access.to_owned(),
                    refresh_token: None,
                    expires_at: None,
                }),
                external: External {
                    id,
                    label,
                    data: Value::Null,
                },
            })
        })
    }

    fn verify_webhook(
        &self,
        _ctx: &ProviderCtx<'_>,
        _webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        Err(RelayError::Unsupported {
            operation: "ClickUp webhooks",
        })
    }
}

fn failed(reason: &'static str) -> RelayError {
    #[allow(
        clippy::expect_used,
        reason = "the literal is a compile-time-valid provider id"
    )]
    RelayError::Provider {
        provider: jian_protocol::relay::ProviderId::try_from("clickup")
            .expect("ClickUp's provider id is valid"),
        reason: reason.to_owned(),
    }
}
