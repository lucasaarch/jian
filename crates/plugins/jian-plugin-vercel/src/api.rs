//! Bounded Vercel API client. It keeps bearer tokens and response bodies out of errors and logs.

use jian_plugin_api::{AccountContext, HttpRequest, HttpResponse, Secret};
use serde_json::Value;

use crate::error::VercelError;

const API: &str = "https://api.vercel.com";
const MAX_RESPONSE: usize = 1_000_000;

pub(crate) async fn verify_account(
    ctx: &AccountContext<'_>,
    token: &Secret,
) -> Result<(), VercelError> {
    let response = send(ctx, token, "GET", "/v2/user").await?;
    if response.status == 200 {
        Ok(())
    } else {
        Err(VercelError::Status(response.status))
    }
}

pub(crate) async fn send(
    ctx: &AccountContext<'_>,
    token: &Secret,
    method: &str,
    path: &str,
) -> Result<HttpResponse, VercelError> {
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
            body: None,
        })
        .await
        .map_err(|_| VercelError::Unavailable)?;
    if response.body.len() > MAX_RESPONSE {
        return Err(VercelError::Response);
    }
    Ok(response)
}

pub(crate) fn json(response: &HttpResponse) -> Result<Value, VercelError> {
    if !(200..300).contains(&response.status) {
        return Err(VercelError::Status(response.status));
    }
    serde_json::from_slice(&response.body).map_err(|_| VercelError::Response)
}
