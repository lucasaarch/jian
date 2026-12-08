//! Bounded Slack Web API calls. Tokens and response bodies stay out of errors and logs.

use std::fmt::Write as _;

use jian_plugin_api::{AccountContext, HttpRequest, HttpResponse, Secret};
use serde_json::Value;

use crate::error::SlackError;

const API: &str = "https://slack.com/api";
const MAX_RESPONSE: usize = 1_000_000;

pub(crate) async fn get(
    ctx: &AccountContext<'_>,
    token: &Secret,
    method: &str,
    params: &[(&str, &str)],
) -> Result<Value, SlackError> {
    let mut url = format!("{API}/{method}");
    if !params.is_empty() {
        url.push('?');
        for (index, (key, value)) in params.iter().enumerate() {
            if index > 0 {
                url.push('&');
            }
            url.push_str(key);
            url.push('=');
            url.push_str(&encode(value));
        }
    }
    let answer = send(ctx, token, "GET", url, None).await?;
    parse(&answer)
}

pub(crate) async fn post(
    ctx: &AccountContext<'_>,
    token: &Secret,
    method: &str,
    body: Value,
) -> Result<Value, SlackError> {
    let answer = send(ctx, token, "POST", format!("{API}/{method}"), Some(body)).await?;
    parse(&answer)
}

async fn send(
    ctx: &AccountContext<'_>,
    token: &Secret,
    method: &str,
    url: String,
    body: Option<Value>,
) -> Result<HttpResponse, SlackError> {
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
            body: body.map(|value| value.to_string().into_bytes()),
        })
        .await
        .map_err(|_| SlackError::Unavailable)?;
    if response.body.len() > MAX_RESPONSE {
        return Err(SlackError::Response);
    }
    Ok(response)
}

fn parse(response: &HttpResponse) -> Result<Value, SlackError> {
    if !(200..300).contains(&response.status) {
        return Err(SlackError::Api(format!("HTTP {}", response.status)));
    }
    let answer: Value = serde_json::from_slice(&response.body).map_err(|_| SlackError::Response)?;
    if answer["ok"].as_bool() != Some(true) {
        let code = answer["error"]
            .as_str()
            .filter(|text| {
                text.len() <= 80 && text.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
            })
            .unwrap_or("unknown_error");
        return Err(SlackError::Api(code.to_owned()));
    }
    Ok(answer)
}

fn encode(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}
