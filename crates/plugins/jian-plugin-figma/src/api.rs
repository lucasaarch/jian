//! Bounded Figma REST client. Tokens and response bodies stay out of errors and logs.

use jian_plugin_api::{AccountContext, HttpRequest, HttpResponse, Secret};
use serde_json::Value;

use crate::error::FigmaError;

const API: &str = "https://api.figma.com";
const MAX_RESPONSE: usize = 1_000_000;

pub(crate) async fn verify_account(
    ctx: &AccountContext<'_>,
    token: &Secret,
) -> Result<(), FigmaError> {
    let response = send(ctx, token, "GET", "/v1/me", None).await?;
    if response.status == 200 {
        Ok(())
    } else {
        Err(FigmaError::Status(response.status))
    }
}

pub(crate) async fn send(
    ctx: &AccountContext<'_>,
    token: &Secret,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<HttpResponse, FigmaError> {
    let body = body
        .map(|value| serde_json::to_vec(&value).map_err(|_| FigmaError::Response))
        .transpose()?;
    let response = ctx
        .http(HttpRequest {
            method: method.to_owned(),
            url: format!("{API}{path}"),
            headers: vec![
                ("x-figma-token".to_owned(), token.expose().to_owned()),
                ("accept".to_owned(), "application/json".to_owned()),
                ("content-type".to_owned(), "application/json".to_owned()),
            ],
            body,
        })
        .await
        .map_err(|_| FigmaError::Unavailable)?;
    if response.body.len() > MAX_RESPONSE {
        return Err(FigmaError::Response);
    }
    Ok(response)
}

pub(crate) fn json(response: &HttpResponse) -> Result<Value, FigmaError> {
    if !(200..300).contains(&response.status) {
        return Err(FigmaError::Status(response.status));
    }
    serde_json::from_slice(&response.body).map_err(|_| FigmaError::Response)
}
