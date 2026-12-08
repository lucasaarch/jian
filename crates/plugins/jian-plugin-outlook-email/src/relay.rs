//! Microsoft delegated OAuth on Jian's relay. The relay keeps the OAuth app secret; the gateway
//! receives the account's refreshable token only once and stores it in the vault.

use jian_protocol::relay::connect::External;
use jian_protocol::relay::token::TokenPair;
use jian_relay::{
    BoxFuture, Exchange, ExchangeRequest, Provider, ProviderCtx, RelayError, StartRequest, Webhook,
    WebhookOutcome,
};
use serde::Deserialize;
use serde_json::Value;
use url::Url;

/// The OAuth application's client ID key in relay `ProviderApp.config`.
pub const CLIENT_ID: &str = "clientId";
/// The OAuth application's secret key in relay `ProviderApp.secrets`.
pub const CLIENT_SECRET: &str = "clientSecret";
const TOKEN_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const GRAPH_ME: &str = "https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName";

/// Microsoft Graph OAuth provider for the Outlook Email plugin.
#[derive(Debug, Default, Clone)]
pub struct OutlookEmailRelay;

#[derive(Deserialize)]
struct OAuthTokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
}

impl OutlookEmailRelay {
    async fn exchange_token(
        &self,
        ctx: &ProviderCtx<'_>,
        form: &[(&str, &str)],
    ) -> Result<OAuthTokens, RelayError> {
        let response = ctx
            .http
            .post(TOKEN_URL)
            .form(form)
            .send()
            .await
            .map_err(|_| failed("Microsoft's token endpoint did not answer"))?;
        if !response.status().is_success() {
            return Err(RelayError::AccessNotProven);
        }
        response
            .json()
            .await
            .map_err(|_| failed("Microsoft returned an unreadable token"))
    }
}

impl Provider for OutlookEmailRelay {
    fn authorize_url(
        &self,
        ctx: &ProviderCtx<'_>,
        request: &StartRequest<'_>,
    ) -> Result<String, RelayError> {
        let client_id = client_id(ctx)?;
        let scopes = request
            .params
            .and_then(|params| params["scopes"].as_str())
            .unwrap_or("openid profile offline_access User.Read Mail.Read Mail.Send");
        let mut url = Url::parse("https://login.microsoftonline.com/common/oauth2/v2.0/authorize")
            .map_err(|_| failed("Microsoft's authorization address is invalid"))?;
        url.query_pairs_mut()
            .append_pair("client_id", client_id)
            .append_pair("response_type", "code")
            .append_pair("redirect_uri", request.redirect_uri)
            .append_pair("response_mode", "query")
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
                .find(|(key, _)| key == "code")
                .map(|(_, value)| value.as_str())
                .filter(|code| !code.is_empty() && code.len() <= 2048)
                .ok_or(RelayError::AccessNotProven)?;
            let id = client_id(ctx)?;
            let secret = client_secret(ctx)?;
            let tokens = self
                .exchange_token(
                    ctx,
                    &[
                        ("client_id", id),
                        ("client_secret", secret),
                        ("grant_type", "authorization_code"),
                        ("code", code),
                        ("redirect_uri", request.redirect_uri),
                        ("code_verifier", request.code_verifier),
                    ],
                )
                .await?;
            let response = ctx
                .http
                .get(GRAPH_ME)
                .bearer_auth(&tokens.access_token)
                .send()
                .await
                .map_err(|_| failed("Microsoft Graph could not verify the Outlook account"))?;
            if !response.status().is_success() {
                return Err(RelayError::AccessNotProven);
            }
            let me: Value = response
                .json()
                .await
                .map_err(|_| failed("Microsoft Graph returned an unreadable account"))?;
            let external_id = me["id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .ok_or(RelayError::AccessNotProven)?;
            let label = me["mail"]
                .as_str()
                .or_else(|| me["userPrincipalName"].as_str())
                .map(str::to_owned);
            Ok(Exchange {
                tokens: Some(pair(tokens)),
                external: External {
                    id: external_id.to_owned(),
                    label,
                    data: Value::Null,
                },
            })
        })
    }

    fn refresh<'a>(
        &'a self,
        ctx: &'a ProviderCtx<'a>,
        refresh_token: &'a jian_relay::Secret,
    ) -> BoxFuture<'a, Result<TokenPair, RelayError>> {
        Box::pin(async move {
            let id = client_id(ctx)?;
            let secret = client_secret(ctx)?;
            let tokens = self
                .exchange_token(
                    ctx,
                    &[
                        ("client_id", id),
                        ("client_secret", secret),
                        ("grant_type", "refresh_token"),
                        ("refresh_token", refresh_token.expose()),
                        (
                            "scope",
                            "openid profile offline_access User.Read Mail.Read Mail.Send",
                        ),
                    ],
                )
                .await
                .map_err(|error| match error {
                    RelayError::AccessNotProven => RelayError::RefreshInvalid,
                    other => other,
                })?;
            Ok(pair(tokens))
        })
    }

    fn verify_webhook(
        &self,
        _ctx: &ProviderCtx<'_>,
        _webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        Err(RelayError::Unsupported {
            operation: "Outlook Email webhooks",
        })
    }
}

fn pair(tokens: OAuthTokens) -> TokenPair {
    TokenPair {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: tokens
            .expires_in
            .map(|seconds| now().saturating_add(seconds)),
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_secs() as i64)
        .unwrap_or(0)
}

fn client_id<'a>(ctx: &'a ProviderCtx<'a>) -> Result<&'a str, RelayError> {
    ctx.app.config[CLIENT_ID]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| failed("Outlook's client id is missing"))
}

fn client_secret<'a>(ctx: &'a ProviderCtx<'a>) -> Result<&'a str, RelayError> {
    ctx.app
        .secrets
        .get(CLIENT_SECRET)
        .map(jian_relay::Secret::expose)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| failed("Outlook's client secret is missing"))
}

fn failed(reason: &'static str) -> RelayError {
    match jian_protocol::relay::ProviderId::try_from("outlook_email") {
        Ok(provider) => RelayError::Provider {
            provider,
            reason: reason.to_owned(),
        },
        Err(_) => RelayError::AccessNotProven,
    }
}
