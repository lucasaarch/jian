//! Bounded `HeyGen` API client. API keys and response bodies never enter errors.

use jian_plugin_api::{AccountContext, HttpRequest, HttpResponse, Secret};
use serde_json::Value;

use crate::error::HeyGenError;

const API: &str = "https://api.heygen.com";
const MAX_RESPONSE: usize = 1_000_000;

pub(crate) async fn verify_account(
    ctx: &AccountContext<'_>,
    key: &Secret,
) -> Result<(), HeyGenError> {
    let response = send(ctx, key, "GET", "/v3/avatars", None).await?;
    if response.status == 200 {
        Ok(())
    } else {
        Err(HeyGenError::Status(response.status))
    }
}

pub(crate) async fn send(
    ctx: &AccountContext<'_>,
    key: &Secret,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<HttpResponse, HeyGenError> {
    let body = body
        .map(|value| {
            serde_json::to_vec(&value).map_err(|_| HeyGenError::Input("the request is invalid"))
        })
        .transpose()?;
    let response = ctx
        .http(HttpRequest {
            method: method.to_owned(),
            url: format!("{API}{path}"),
            headers: vec![
                ("x-api-key".to_owned(), key.expose().to_owned()),
                ("accept".to_owned(), "application/json".to_owned()),
                ("content-type".to_owned(), "application/json".to_owned()),
            ],
            body,
        })
        .await
        .map_err(|_| HeyGenError::Unavailable)?;
    if response.body.len() > MAX_RESPONSE {
        return Err(HeyGenError::Response);
    }
    Ok(response)
}

pub(crate) fn json(response: &HttpResponse) -> Result<Value, HeyGenError> {
    if !(200..300).contains(&response.status) {
        return Err(HeyGenError::Status(response.status));
    }
    if response.body.is_empty() {
        return Ok(serde_json::json!({ "ok": true }));
    }
    serde_json::from_slice(&response.body).map_err(|_| HeyGenError::Response)
}
