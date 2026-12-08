//! Microsoft Graph calls through the host's guarded HTTP client.

use std::time::{SystemTime, UNIX_EPOCH};

use jian_plugin_api::{AccountContext, HostError, HttpRequest, PluginError, Secret};
use jian_protocol::relay::token::{RefreshBody, TokenPair};
use jian_protocol::relay::{ProviderId, token_refresh_path};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

use crate::OUTLOOK_CALENDAR_ID;
use crate::error::CalendarError;

/// Microsoft Graph v1.0 endpoint.
pub const GRAPH_BASE: &str = "https://graph.microsoft.com/v1.0";
const RENEW_BEFORE: i64 = 120;
const MAX_BODY: usize = 1_000_000;

#[derive(Clone, Deserialize, Serialize)]
struct Credentials {
    access_token: String,
    refresh_token: Option<String>,
    expires_at: Option<i64>,
}

/// One signed-in Outlook Calendar account.
pub struct Api<'a> {
    ctx: &'a AccountContext<'a>,
    token: Secret,
}

impl<'a> Api<'a> {
    /// Reads or refreshes the account's delegated token before use.
    pub async fn new(ctx: &'a AccountContext<'a>) -> Result<Self, CalendarError> {
        let token = bearer(ctx).await?;
        Ok(Self { ctx, token })
    }

    /// Requests a fixed Microsoft Graph path and returns the decoded JSON body.
    pub async fn request(
        &self,
        method: &str,
        segments: &[&str],
        query: &[(&str, &str)],
        body: Option<Value>,
    ) -> Result<Value, CalendarError> {
        let mut url = Url::parse(GRAPH_BASE)
            .map_err(|_| CalendarError::Config("Microsoft Graph base URL is invalid"))?;
        {
            let mut path = url
                .path_segments_mut()
                .map_err(|()| CalendarError::Config("Microsoft Graph URL cannot accept a path"))?;
            for segment in segments {
                path.push(segment);
            }
        }
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query.iter().copied());
        }
        let response = self
            .ctx
            .http(HttpRequest {
                method: method.to_owned(),
                url: url.into(),
                headers: vec![
                    (
                        "authorization".to_owned(),
                        format!("Bearer {}", self.token.expose()),
                    ),
                    ("accept".to_owned(), "application/json".to_owned()),
                    ("content-type".to_owned(), "application/json".to_owned()),
                    (
                        "prefer".to_owned(),
                        "outlook.body-content-type=\"text\"".to_owned(),
                    ),
                ],
                body: body.map(|body| body.to_string().into_bytes()),
            })
            .await
            .map_err(|error| CalendarError::Transport(error.to_string()))?;
        if response.body.len() > MAX_BODY {
            return Err(CalendarError::Api {
                status: response.status,
                message: "the response exceeded the 1 MB limit".to_owned(),
            });
        }
        if !(200..300).contains(&response.status) {
            if response.status == 401 {
                return Err(CalendarError::NeedsLogin);
            }
            let value: Value = serde_json::from_slice(&response.body).unwrap_or(Value::Null);
            let message = value["error"]["code"].as_str().unwrap_or("request failed");
            return Err(CalendarError::Api {
                status: response.status,
                message: message.chars().take(120).collect(),
            });
        }
        if response.body.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&response.body).map_err(|_| CalendarError::Api {
            status: response.status,
            message: "Microsoft Graph returned unreadable JSON".to_owned(),
        })
    }
}

async fn bearer(ctx: &AccountContext<'_>) -> Result<Secret, CalendarError> {
    let secret = ctx.secret().await?;
    let credentials = read(&secret)?;
    if fresh(&credentials).is_some() {
        return Ok(Secret::new(credentials.access_token));
    }
    if credentials.refresh_token.is_none() {
        return Err(CalendarError::NeedsLogin);
    }
    let stale = credentials.access_token;
    let changed = ctx
        .update_secret(Box::new(move |current| {
            Box::pin(async move {
                let mut credentials = read(&current).map_err(|error| error.to_string())?;
                if fresh(&credentials).is_some() && credentials.access_token != stale {
                    return Ok(current);
                }
                let refresh = credentials
                    .refresh_token
                    .as_deref()
                    .ok_or_else(|| "needs sign in".to_owned())?;
                let provider = ProviderId::try_from(OUTLOOK_CALENDAR_ID)
                    .map_err(|_| "provider is not configured".to_owned())?;
                let answer = ctx
                    .relay(jian_plugin_api::RelayCall {
                        path: token_refresh_path(&provider),
                        body: json!(RefreshBody {
                            refresh_token: refresh.to_owned()
                        }),
                    })
                    .await
                    .map_err(|error| match error {
                        PluginError::Host(HostError::RelayRefused { code, .. })
                            if code == "refresh_invalid" =>
                        {
                            "needs sign in".to_owned()
                        }
                        other => other.to_string(),
                    })?;
                let pair: TokenPair = serde_json::from_value(answer)
                    .map_err(|_| "the Jian relay's token response is unreadable".to_owned())?;
                credentials.access_token = pair.access_token;
                if pair.refresh_token.is_some() {
                    credentials.refresh_token = pair.refresh_token;
                }
                credentials.expires_at = pair.expires_at;
                serde_json::to_string(&credentials)
                    .map(Secret::new)
                    .map_err(|_| "the renewed credentials could not be stored".to_owned())
            })
        }))
        .await;
    match changed {
        Ok(true) => {
            let renewed = read(&ctx.secret().await?)?;
            if fresh(&renewed).is_some() {
                Ok(Secret::new(renewed.access_token))
            } else {
                Err(CalendarError::NeedsLogin)
            }
        }
        Ok(false) => Err(CalendarError::NeedsLogin),
        Err(PluginError::Host(HostError::Failed(message))) if message.contains("needs sign in") => {
            Err(CalendarError::NeedsLogin)
        }
        Err(error) => Err(CalendarError::Transport(error.to_string())),
    }
}

fn read(secret: &Secret) -> Result<Credentials, CalendarError> {
    serde_json::from_str(secret.expose())
        .map_err(|_| CalendarError::Config("the stored credentials are unreadable"))
}

fn fresh(credentials: &Credentials) -> Option<&str> {
    let now: i64 = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_secs()
        .try_into()
        .ok()?;
    (credentials.expires_at? - now > RENEW_BEFORE).then_some(credentials.access_token.as_str())
}
