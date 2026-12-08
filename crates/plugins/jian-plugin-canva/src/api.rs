//! Authenticated calls to Canva's pinned Connect API, including serialized refresh-token rotation.

use std::time::{SystemTime, UNIX_EPOCH};

use jian_plugin_api::{AccountContext, HostError, HttpRequest, PluginError, RelayCall, Secret};
use jian_protocol::relay::token::{RefreshBody, TokenPair};
use jian_protocol::relay::{ProviderId, token_refresh_path};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::CANVA_ID;
use crate::error::CanvaError;

/// Canva REST API v1 origin.
pub const API_BASE: &str = "https://api.canva.com/rest/v1";
const RENEW_BEFORE: i64 = 120;
const RESPONSE_LIMIT: usize = 1024 * 1024;

#[derive(Clone, Deserialize, serde::Serialize)]
struct Credentials {
    access_token: String,
    refresh_token: Option<String>,
    expires_at: Option<i64>,
}

impl Credentials {
    fn read(secret: &Secret) -> Result<Self, CanvaError> {
        serde_json::from_str(secret.expose())
            .map_err(|_| CanvaError::Config("stored credentials are unreadable"))
    }

    fn valid(&self) -> bool {
        self.expires_at
            .is_none_or(|time| time > now().saturating_add(RENEW_BEFORE))
    }
}

/// Client for a single connected Canva account.
pub struct Api<'a> {
    ctx: &'a AccountContext<'a>,
}

impl<'a> Api<'a> {
    /// Checks that a token is present and refreshes it before expiry.
    pub async fn new(ctx: &'a AccountContext<'a>) -> Result<Self, CanvaError> {
        let api = Self { ctx };
        api.bearer().await?;
        Ok(api)
    }

    /// Sends a request to a fixed relative path and accepts only bounded JSON responses.
    pub async fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, CanvaError> {
        let token = self.bearer().await?;
        let response = self
            .ctx
            .http(HttpRequest {
                method: method.to_owned(),
                url: format!("{API_BASE}/{}", path.trim_start_matches('/')),
                headers: vec![
                    (
                        "authorization".to_owned(),
                        format!("Bearer {}", token.expose()),
                    ),
                    ("accept".to_owned(), "application/json".to_owned()),
                    ("content-type".to_owned(), "application/json".to_owned()),
                ],
                body: body.map(|value| value.to_string().into_bytes()),
            })
            .await?;
        if response.body.len() >= RESPONSE_LIMIT {
            return Err(CanvaError::Transport(
                "Canva's response exceeded the 1 MiB limit".to_owned(),
            ));
        }
        let answer: Value = serde_json::from_slice(&response.body).unwrap_or(Value::Null);
        if response.status == 401 {
            return Err(CanvaError::NeedsLogin);
        }
        if !(200..300).contains(&response.status) {
            let message = answer["message"]
                .as_str()
                .or_else(|| answer["error"].as_str())
                .unwrap_or("no reason given");
            return Err(CanvaError::Api {
                status: response.status,
                message: message.chars().take(400).collect(),
            });
        }
        Ok(answer)
    }

    async fn bearer(&self) -> Result<Secret, CanvaError> {
        let credentials = Credentials::read(&self.ctx.secret().await?)?;
        if credentials.valid() {
            return Ok(Secret::new(credentials.access_token));
        }
        if credentials.refresh_token.is_none() {
            return Err(CanvaError::NeedsLogin);
        }
        self.ctx
            .update_secret(Box::new(move |current| {
                Box::pin(async move {
                    let mut credentials =
                        Credentials::read(&current).map_err(|error| error.to_string())?;
                    if credentials.valid() {
                        return Ok(current);
                    }
                    let refresh = credentials
                        .refresh_token
                        .as_deref()
                        .ok_or_else(|| "needs login".to_owned())?;
                    let provider = ProviderId::try_from(CANVA_ID)
                        .map_err(|_| "Canva relay provider is invalid".to_owned())?;
                    let answer = self
                        .ctx
                        .relay(RelayCall {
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
                                "needs login".to_owned()
                            }
                            other => other.to_string(),
                        })?;
                    let pair: TokenPair = serde_json::from_value(answer).map_err(|_| {
                        "the relay's Canva refresh response is unreadable".to_owned()
                    })?;
                    credentials.access_token = pair.access_token;
                    if pair.refresh_token.is_some() {
                        credentials.refresh_token = pair.refresh_token;
                    }
                    credentials.expires_at = pair.expires_at;
                    serde_json::to_string(&credentials)
                        .map(Secret::new)
                        .map_err(|_| "the Canva credentials could not be stored".to_owned())
                })
            }))
            .await
            .map_err(|error| {
                if error.to_string().contains("refresh_invalid")
                    || error.to_string().contains("needs login")
                {
                    CanvaError::NeedsLogin
                } else {
                    CanvaError::Transport(error.to_string())
                }
            })?;
        Credentials::read(&self.ctx.secret().await?)
            .map(|credentials| Secret::new(credentials.access_token))
    }
}

/// Unix seconds for token expiry comparisons.
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| {
            i64::try_from(duration.as_secs()).unwrap_or(i64::MAX)
        })
}
