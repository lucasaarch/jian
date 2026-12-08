//! Fixed-host Higgsfield API requests. Credentials and provider error bodies never reach logs.

use jian_plugin_api::{AccountContext, HttpRequest, HttpResponse};
use serde_json::Value;

use crate::error::HiggsfieldError;

const API: &str = "https://api.higgsfield.ai";
const MAX_RESPONSE: usize = 1_000_000;

pub(crate) async fn verify(
    ctx: &AccountContext<'_>,
    key_id: &str,
    key_secret: &str,
) -> Result<(), HiggsfieldError> {
    // The API documents request status as an authenticated read; this impossible UUID asks
    // nothing of a real generation and distinguishes invalid credentials (401) from no request.
    let response = send(
        ctx,
        key_id,
        key_secret,
        "GET",
        "/requests/00000000-0000-0000-0000-000000000000/status",
        None,
        None,
    )
    .await?;
    match response.status {
        200 | 404 => Ok(()),
        status => Err(HiggsfieldError::Status(status)),
    }
}

pub(crate) async fn send(
    ctx: &AccountContext<'_>,
    key_id: &str,
    key_secret: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
    idempotency_key: Option<&str>,
) -> Result<HttpResponse, HiggsfieldError> {
    let mut headers = vec![
        (
            "authorization".to_owned(),
            format!("Key {key_id}:{key_secret}"),
        ),
        ("accept".to_owned(), "application/json".to_owned()),
    ];
    if body.is_some() {
        headers.push(("content-type".to_owned(), "application/json".to_owned()));
    }
    if let Some(key) = idempotency_key {
        headers.push(("idempotency-key".to_owned(), key.to_owned()));
    }
    let response = ctx
        .http(HttpRequest {
            method: method.to_owned(),
            url: format!("{API}{path}"),
            headers,
            body: body.map(|body| body.to_string().into_bytes()),
        })
        .await
        .map_err(|_| HiggsfieldError::Unavailable)?;
    if response.body.len() > MAX_RESPONSE {
        return Err(HiggsfieldError::Response);
    }
    Ok(response)
}

pub(crate) fn json(response: &HttpResponse) -> Result<Value, HiggsfieldError> {
    if !(200..300).contains(&response.status) {
        return Err(HiggsfieldError::Status(response.status));
    }
    if response.body.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&response.body).map_err(|_| HiggsfieldError::Response)
}
