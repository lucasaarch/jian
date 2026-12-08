//! The Microsoft Graph v1.0 client; bearer tokens never appear in errors.

use jian_plugin_api::{AccountContext, HttpRequest, Secret};
use serde_json::Value;
use url::Url;

use crate::error::TeamsError;

const API: &str = "https://graph.microsoft.com/v1.0";
const MAX_RESPONSE: usize = 1_000_000;

pub(crate) async fn verify(ctx: &AccountContext<'_>, token: &Secret) -> Result<(), TeamsError> {
    let result = send(ctx, token, "GET", "/me?$select=id,displayName", None).await?;
    if result.status == 200 {
        Ok(())
    } else {
        Err(TeamsError::Status(result.status))
    }
}

pub(crate) async fn send(
    ctx: &AccountContext<'_>,
    token: &Secret,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<jian_plugin_api::HttpResponse, TeamsError> {
    let url = if path.starts_with("https://") {
        let parsed = Url::parse(path).map_err(|_| TeamsError::Input("invalid nextLink"))?;
        if parsed.scheme() != "https"
            || parsed.host_str() != Some("graph.microsoft.com")
            || parsed.port().is_some()
            || !parsed.path().starts_with("/v1.0/")
            || parsed.username() != ""
            || parsed.password().is_some()
        {
            return Err(TeamsError::Input(
                "nextLink must point to Microsoft Graph v1.0",
            ));
        }
        parsed.to_string()
    } else {
        if !path.starts_with('/') || path.starts_with("//") || path.contains('#') {
            return Err(TeamsError::Input("invalid Graph path"));
        }
        format!("{API}{path}")
    };
    let response = ctx
        .http(HttpRequest {
            method: method.to_owned(),
            url,
            headers: vec![
                (
                    "authorization".to_owned(),
                    format!("Bearer {}", token.expose()),
                ),
                ("accept".to_owned(), "application/json".to_owned()),
                ("content-type".to_owned(), "application/json".to_owned()),
            ],
            body: body.map(|body| body.to_string().into_bytes()),
        })
        .await
        .map_err(|_| TeamsError::Transport)?;
    if response.body.len() > MAX_RESPONSE {
        return Err(TeamsError::Response);
    }
    if !(200..300).contains(&response.status) {
        return Err(TeamsError::Status(response.status));
    }
    Ok(response)
}

pub(crate) async fn json(
    ctx: &AccountContext<'_>,
    token: &Secret,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, TeamsError> {
    let response = send(ctx, token, method, path, body).await?;
    serde_json::from_slice(&response.body).map_err(|_| TeamsError::Response)
}
