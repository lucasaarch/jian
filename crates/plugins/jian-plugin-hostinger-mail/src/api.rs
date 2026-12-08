//! The bounded Hostinger Mail API client. Tokens and response bodies stay out of errors.

use jian_plugin_api::{AccountContext, HttpRequest, HttpResponse, Secret};
use serde_json::Value;

use crate::error::MailError;

const API: &str = "https://api.mail.hostinger.com/api/v1";
const MAX_RESPONSE: usize = 1_000_000;

pub(crate) async fn mailboxes(
    ctx: &AccountContext<'_>,
    token: &Secret,
) -> Result<Value, MailError> {
    request(ctx, token, "GET", "/me", None).await
}

pub(crate) async fn request(
    ctx: &AccountContext<'_>,
    token: &Secret,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, MailError> {
    let response = ctx
        .http(HttpRequest {
            method: method.to_owned(),
            url: format!("{API}{path}"),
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
        .await
        .map_err(|_| MailError::Unavailable)?;
    decode(&response)
}

fn decode(response: &HttpResponse) -> Result<Value, MailError> {
    if !(200..300).contains(&response.status) {
        return Err(MailError::Status(response.status));
    }
    if response.status == 204 {
        return Ok(Value::Null);
    }
    if response.body.len() > MAX_RESPONSE {
        return Err(MailError::Response);
    }
    serde_json::from_slice(&response.body).map_err(|_| MailError::Response)
}
