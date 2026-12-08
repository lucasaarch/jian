//! Railway's official GraphQL endpoint, accessed only through Jian's HTTP capability.

use jian_plugin_api::{AccountContext, HttpRequest, Secret};
use serde_json::{Value, json};

use crate::error::RailwayError;

const ENDPOINT: &str = "https://backboard.railway.com/graphql/v2";

pub(crate) async fn verify(ctx: &AccountContext<'_>, token: &Secret) -> Result<(), String> {
    let query = match token_type(ctx).map_err(|_| "the Railway token type is invalid".to_owned())? {
        "project" => "query { projectToken { projectId environmentId } }",
        "account" => "query { me { id name } }",
        _ => "query { projects { edges { node { id } } } }",
    };
    request(ctx, token, query, json!({}))
        .await
        .map(|_| ())
        .map_err(|error| match error {
            RailwayError::Input(_) => "the Railway token type is invalid".to_owned(),
            _ => "Railway could not verify this token; check its type and access".to_owned(),
        })
}

pub(crate) fn token_type(ctx: &AccountContext<'_>) -> Result<&'static str, RailwayError> {
    match ctx
        .account()
        .config
        .get("token_type")
        .and_then(Value::as_str)
    {
        Some("account") => Ok("account"),
        Some("workspace") => Ok("workspace"),
        Some("project") => Ok("project"),
        _ => Err(RailwayError::Input("the Railway token type is invalid")),
    }
}

pub(crate) async fn request(
    ctx: &AccountContext<'_>,
    token: &Secret,
    query: &str,
    variables: Value,
) -> Result<Value, RailwayError> {
    let token_value = token.expose();
    let auth = if token_type(ctx)? == "project" {
        ("project-access-token".to_owned(), token_value.to_owned())
    } else {
        ("authorization".to_owned(), format!("Bearer {token_value}"))
    };
    let body = json!({"query": query, "variables": variables}).to_string();
    let response = ctx
        .http(HttpRequest {
            method: "POST".to_owned(),
            url: ENDPOINT.to_owned(),
            headers: vec![
                auth,
                ("content-type".to_owned(), "application/json".to_owned()),
                ("accept".to_owned(), "application/json".to_owned()),
            ],
            body: Some(body.into_bytes()),
        })
        .await
        .map_err(|_| RailwayError::Unavailable)?;
    if response.status == 429 {
        return Err(RailwayError::Api(
            "rate limit reached; retry later".to_owned(),
        ));
    }
    if response.status >= 500 {
        return Err(RailwayError::Unavailable);
    }
    let body: Value = serde_json::from_slice(&response.body).map_err(|_| RailwayError::Response)?;
    if let Some(errors) = body
        .get("errors")
        .and_then(Value::as_array)
        .filter(|list| !list.is_empty())
    {
        let message = errors
            .iter()
            .take(3)
            .filter_map(|item| item.get("message").and_then(Value::as_str))
            .map(|text| {
                text.replace(token_value, "[redacted]")
                    .chars()
                    .take(250)
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("; ");
        let code = errors
            .iter()
            .filter_map(|item| item.pointer("/extensions/code").and_then(Value::as_str))
            .next()
            .unwrap_or("");
        if code == "INTERNAL_SERVER_ERROR" || message.eq_ignore_ascii_case("not authorized") {
            return Err(RailwayError::Api(
                "not authorized; check the token scope and resource IDs".to_owned(),
            ));
        }
        return Err(RailwayError::Api(if message.is_empty() {
            "request failed".to_owned()
        } else {
            message
        }));
    }
    if response.status >= 400 {
        return Err(RailwayError::Status(response.status));
    }
    body.get("data").cloned().ok_or(RailwayError::Response)
}
