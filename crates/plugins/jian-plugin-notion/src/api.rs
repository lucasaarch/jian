//! The bounded Notion API client. Tokens and response bodies stay out of errors and logs.

use jian_plugin_api::{AccountContext, HttpRequest, HttpResponse, Secret};
use serde_json::Value;

use crate::error::NotionError;

pub(crate) const API: &str = "https://api.notion.com/v1";
const VERSION: &str = "2026-03-11";
const MAX_RESPONSE: usize = 1_000_000;

pub(crate) async fn verify_account(
    ctx: &AccountContext<'_>,
    token: &Secret,
) -> Result<(), NotionError> {
    let answer = send_with(
        |request| ctx.http(request),
        token.expose(),
        "GET",
        "/users/me",
        None,
    )
    .await?;
    if answer.status == 200 {
        Ok(())
    } else {
        Err(NotionError::Status(answer.status))
    }
}

pub(crate) async fn send(
    ctx: &AccountContext<'_>,
    token: &Secret,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, NotionError> {
    let answer = send_with(
        |request| ctx.http(request),
        token.expose(),
        method,
        path,
        body,
    )
    .await?;
    if !(200..300).contains(&answer.status) {
        return Err(NotionError::Status(answer.status));
    }
    serde_json::from_slice(&answer.body).map_err(|_| NotionError::Response)
}

async fn send_with<F, Fut>(
    mut http: F,
    token: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<HttpResponse, NotionError>
where
    F: FnMut(HttpRequest) -> Fut,
    Fut: std::future::Future<Output = Result<HttpResponse, jian_plugin_api::PluginError>>,
{
    let response = http(HttpRequest {
        method: method.to_owned(),
        url: format!("{API}{path}"),
        headers: vec![
            ("authorization".to_owned(), format!("Bearer {token}")),
            ("notion-version".to_owned(), VERSION.to_owned()),
            ("accept".to_owned(), "application/json".to_owned()),
            ("content-type".to_owned(), "application/json".to_owned()),
        ],
        body: body.map(|value| value.to_string().into_bytes()),
    })
    .await
    .map_err(|_| NotionError::Unavailable)?;
    if response.body.len() > MAX_RESPONSE {
        return Err(NotionError::Response);
    }
    Ok(response)
}
