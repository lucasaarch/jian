//! Microsoft's delegated OAuth provider for the Jian relay.
//!
//! The relay binary registers [`OutlookCalendarRelay`] as `outlook_calendar`. The application
//! needs delegated `Calendars.ReadWrite`, `User.Read`, `openid`, `profile`, and `offline_access`
//! scopes. Refresh tokens remain in the gateway vault; the relay adds the app secret only while
//! exchanging or refreshing one. Microsoft bearer tokens expire, so gateways need this relay to
//! keep a connected calendar usable.

use jian_protocol::relay::ProviderId;
use jian_protocol::relay::connect::External;
use jian_protocol::relay::token::TokenPair;
use jian_relay::{
    BoxFuture, Exchange, ExchangeRequest, Provider, ProviderCtx, RelayError, Secret, StartRequest,
    Webhook, WebhookOutcome,
};
use serde::Deserialize;
use serde_json::Value;
use url::Url;

/// The client id key in the relay application's public configuration.
pub const CLIENT_ID: &str = "clientId";
/// The client secret key in the relay application's secret map.
pub const CLIENT_SECRET: &str = "clientSecret";
/// The delegated Microsoft Graph permissions requested during sign-in.
pub const SCOPES: &str = "openid profile offline_access User.Read Calendars.ReadWrite";
const AUTHORIZE: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const TOKEN: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const GRAPH_ME: &str =
    "https://graph.microsoft.com/v1.0/me?$select=id,displayName,userPrincipalName";

/// Outlook Calendar's OAuth implementation. It has no mutable state.
#[derive(Clone, Copy, Debug, Default)]
pub struct OutlookCalendarRelay;

#[derive(Deserialize)]
struct TokenAnswer {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
    error: Option<String>,
}

impl Provider for OutlookCalendarRelay {
    fn authorize_url(
        &self,
        ctx: &ProviderCtx<'_>,
        request: &StartRequest<'_>,
    ) -> Result<String, RelayError> {
        let client_id = client_id(ctx)?;
        let mut url =
            Url::parse(AUTHORIZE).map_err(|_| failed("Microsoft authorize URL is invalid"))?;
        url.query_pairs_mut()
            .append_pair("client_id", client_id)
            .append_pair("response_type", "code")
            .append_pair("redirect_uri", request.redirect_uri)
            .append_pair("response_mode", "query")
            .append_pair("scope", SCOPES)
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
                .find(|(key, _)| key == "code")
                .map(|(_, value)| value.as_str())
                .filter(|code| !code.is_empty() && code.len() <= 4096)
                .ok_or(RelayError::AccessNotProven)?;
            let tokens = token_request(
                ctx,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", request.redirect_uri),
                    ("code_verifier", request.code_verifier),
                ],
            )
            .await
            .map_err(|error| match error {
                RelayError::Provider { reason, .. } if reason.contains("invalid_grant") => {
                    RelayError::AccessNotProven
                }
                other => other,
            })?;
            let access_token = tokens
                .access_token
                .as_deref()
                .ok_or(RelayError::AccessNotProven)?;
            let response = ctx
                .http
                .get(GRAPH_ME)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| failed("Microsoft Graph did not answer the account lookup"))?;
            if !response.status().is_success() {
                return Err(RelayError::AccessNotProven);
            }
            let me: Value = response
                .json()
                .await
                .map_err(|_| failed("Microsoft Graph returned unreadable account data"))?;
            let id = me["id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .ok_or(RelayError::AccessNotProven)?;
            let label = me["displayName"]
                .as_str()
                .or_else(|| me["userPrincipalName"].as_str())
                .map(str::to_owned);
            Ok(Exchange {
                tokens: Some(tokens.pair(ctx.now)?),
                external: External {
                    id: id.to_owned(),
                    label,
                    data: serde_json::json!({}),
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
            let tokens = token_request(
                ctx,
                &[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", refresh_token.expose()),
                ],
            )
            .await
            .map_err(|error| match error {
                RelayError::Provider { reason, .. } if reason.contains("invalid_grant") => {
                    RelayError::RefreshInvalid
                }
                other => other,
            })?;
            tokens.pair(ctx.now)
        })
    }

    fn verify_webhook(
        &self,
        _ctx: &ProviderCtx<'_>,
        _webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        Err(RelayError::Unsupported {
            operation: "Outlook Calendar webhooks",
        })
    }
}

impl TokenAnswer {
    fn pair(self, now: i64) -> Result<TokenPair, RelayError> {
        Ok(TokenPair {
            access_token: self
                .access_token
                .filter(|token| !token.is_empty())
                .ok_or_else(|| failed("Microsoft returned no access token"))?,
            refresh_token: self.refresh_token,
            expires_at: self.expires_in.map(|seconds| now.saturating_add(seconds)),
        })
    }
}

async fn token_request(
    ctx: &ProviderCtx<'_>,
    fields: &[(&str, &str)],
) -> Result<TokenAnswer, RelayError> {
    let client_id = client_id(ctx)?;
    let secret = ctx
        .app
        .secrets
        .get(CLIENT_SECRET)
        .map(Secret::expose)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| failed("the relay's Microsoft app has no client secret"))?;
    let mut form = fields.to_vec();
    form.extend([
        ("client_id", client_id),
        ("client_secret", secret),
        ("scope", SCOPES),
    ]);
    let response = ctx
        .http
        .post(TOKEN)
        .form(&form)
        .send()
        .await
        .map_err(|_| failed("Microsoft's token endpoint did not answer"))?;
    let status = response.status();
    let answer: TokenAnswer = response
        .json()
        .await
        .map_err(|_| failed("Microsoft returned an unreadable token response"))?;
    if !status.is_success() {
        let reason = answer
            .error
            .as_deref()
            .filter(|code| code.len() < 80)
            .unwrap_or("token request failed");
        return Err(failed(format!("Microsoft OAuth: {reason}")));
    }
    if answer.access_token.as_deref().is_none_or(str::is_empty) {
        return Err(failed("Microsoft returned no access token"));
    }
    Ok(answer)
}

fn client_id<'a>(ctx: &'a ProviderCtx<'a>) -> Result<&'a str, RelayError> {
    ctx.app.config[CLIENT_ID]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| failed("the relay's Microsoft app has no client id"))
}

fn failed(reason: impl Into<String>) -> RelayError {
    // The literal is fixed here and satisfies ProviderId's lowercase, short-id contract.
    #[allow(
        clippy::expect_used,
        reason = "the fixed Outlook Calendar id is valid by construction"
    )]
    let provider =
        ProviderId::try_from(crate::OUTLOOK_CALENDAR_ID).expect("fixed plugin id is valid");
    RelayError::Provider {
        provider,
        reason: reason.into(),
    }
}
