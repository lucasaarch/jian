//! Authenticated `ClickUp` REST calls through the host's outbound HTTP boundary.

use jian_plugin_api::{AccountContext, HttpRequest, Secret};
use serde::Deserialize;
use serde_json::Value;

use crate::error::ClickUpError;

/// `ClickUp` API v2 base URL.
pub const API_BASE: &str = "https://api.clickup.com/api/v2";

#[derive(Deserialize)]
struct Credentials {
    access_token: String,
}

/// A client for the current account's `ClickUp` authorization.
pub struct Api<'a> {
    ctx: &'a AccountContext<'a>,
    token: Secret,
}

impl<'a> Api<'a> {
    /// Reads the access token from the account vault secret.
    pub async fn new(ctx: &'a AccountContext<'a>) -> Result<Self, ClickUpError> {
        let secret = ctx.secret().await?;
        let credentials: Credentials = serde_json::from_str(secret.expose())
            .map_err(|_| ClickUpError::Config("the stored credentials are unreadable"))?;
        if credentials.access_token.is_empty() {
            return Err(ClickUpError::NeedsLogin);
        }
        Ok(Self {
            ctx,
            token: Secret::new(credentials.access_token),
        })
    }

    /// Sends a request to a fixed `ClickUp` API path and decodes its JSON response.
    pub async fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, ClickUpError> {
        let url = format!("{API_BASE}/{}", path.trim_start_matches('/'));
        let request = HttpRequest {
            method: method.to_owned(),
            url,
            headers: vec![
                (
                    "authorization".to_owned(),
                    format!("Bearer {}", self.token.expose()),
                ),
                ("accept".to_owned(), "application/json".to_owned()),
                ("content-type".to_owned(), "application/json".to_owned()),
            ],
            body: body.map(|value| value.to_string().into_bytes()),
        };
        let response = self
            .ctx
            .http(request)
            .await
            .map_err(|error| ClickUpError::Transport(error.to_string()))?;
        let answer: Value = serde_json::from_slice(&response.body).unwrap_or(Value::Null);
        if response.status == 401 {
            return Err(ClickUpError::NeedsLogin);
        }
        if response.status >= 400 {
            let message = answer["err"]
                .as_str()
                .or_else(|| answer["message"].as_str())
                .unwrap_or("no reason given")
                .replace(self.token.expose(), "[redacted]");
            return Err(ClickUpError::Api {
                status: response.status,
                message: message.chars().take(500).collect(),
            });
        }
        Ok(answer)
    }
}
