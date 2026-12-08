//! Project API and credential binding for one hosted Tool Router endpoint.

use jian_plugin_api::{AccountContext, ConnectContext, HttpRequest, HttpResponse, Secret};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;

use crate::error::Error;

const API_URL: &str = "https://backend.composio.dev/api/v3.1/tool_router/session";
const API_KEY: &str = "x-api-key";

/// The host caps the buffered response at 4 MiB. A lower limit ensures a clipped host body is
/// never interpreted as a complete response.
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_ENDPOINT_BYTES: usize = 4096;
const MAX_HEADER_BYTES: usize = 4096;

#[derive(Clone, Copy)]
pub(crate) enum Host<'a> {
    Connect(&'a ConnectContext<'a>),
    Runtime(&'a AccountContext<'a>),
}

pub(crate) struct Endpoint {
    url: Secret,
    id: Secret,
    query_values: Vec<Secret>,
    headers: Vec<(&'static str, Secret)>,
    key_hash: [u8; 32],
}

impl Endpoint {
    pub(crate) fn matches(&self, key: &Secret) -> bool {
        self.key_hash == key_hash(key)
    }

    pub(crate) async fn post(
        &self,
        host: Host<'_>,
        key: &Secret,
        body: &Value,
        mut headers: Vec<(String, String)>,
    ) -> Result<HttpResponse, Error> {
        if !self.matches(key) {
            return Err(Error::Unavailable);
        }
        if self.headers.is_empty() {
            // Raw Tool Router create returns just the URL. Its documented auth is the same
            // project key used to create the session.
            headers.push((API_KEY.to_owned(), key.expose().to_owned()));
        } else {
            headers.extend(
                self.headers
                    .iter()
                    .map(|(name, value)| ((*name).to_owned(), value.expose().to_owned())),
            );
        }
        post(host, self.url.expose(), headers, body, true).await
    }

    pub(crate) fn sensitive_values(&self) -> impl Iterator<Item = &str> {
        [self.url.expose(), self.id.expose()]
            .into_iter()
            .chain(self.query_values.iter().map(Secret::expose))
            .chain(self.headers.iter().flat_map(|(name, secret)| {
                let text = secret.expose();
                let token = (*name == "authorization")
                    .then(|| text.split_once(' ').map(|(_, token)| token.trim()))
                    .flatten()
                    .filter(|token| !token.is_empty());
                [Some(text), token].into_iter().flatten()
            }))
    }
}

fn key_hash(key: &Secret) -> [u8; 32] {
    Sha256::digest(key.expose().as_bytes()).into()
}

pub(crate) async fn create(host: Host<'_>, user_id: &str, key: &Secret) -> Result<Endpoint, Error> {
    let response = post(
        host,
        API_URL,
        vec![
            (API_KEY.to_owned(), key.expose().to_owned()),
            ("accept".to_owned(), "application/json".to_owned()),
        ],
        &json!({
            "user_id": user_id,
            "manage_connections": { "enable": true },
            "experimental": { "no_elicitation_support_fallback": "deny" },
        }),
        false,
    )
    .await?;
    let data: Value = serde_json::from_slice(&response.body).map_err(|_| Error::Protocol)?;
    if data
        .pointer("/config/user_id")
        .is_some_and(|value| value.as_str() != Some(user_id))
    {
        return Err(Error::Protocol);
    }
    let id = data
        .get("session_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.len() <= 128)
        .ok_or(Error::Protocol)?;
    let mcp = data.get("mcp").ok_or(Error::Protocol)?;
    let url = mcp
        .get("url")
        .and_then(Value::as_str)
        .filter(|url| url.len() <= MAX_ENDPOINT_BYTES)
        .ok_or(Error::Destination)?;
    let parsed = Url::parse(url).map_err(|_| Error::Destination)?;
    // Composio documents the backend origin and an app origin for the Tool Router MCP endpoint.
    // Exact hosts and the returned session ID keep credentials away from other origins and
    // unrelated endpoints. The host's public HTTP client also refuses redirects.
    if mcp.get("type").and_then(Value::as_str) != Some("http")
        || parsed.scheme() != "https"
        || !matches!(
            parsed.host_str(),
            Some("backend.composio.dev" | "app.composio.dev")
        )
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.fragment().is_some()
        || !matches_session(&parsed, id)
    {
        return Err(Error::Destination);
    }
    let encoded = parsed
        .query()
        .unwrap_or_default()
        .split('&')
        .filter_map(|pair| pair.split_once('=').map(|(_, value)| value));
    let query_values: Vec<_> = parsed
        .query_pairs()
        .map(|(_, value)| value.into_owned())
        .chain(encoded.map(str::to_owned))
        .filter(|value| !value.is_empty())
        .map(Secret::new)
        .take(33)
        .collect();
    if query_values.len() > 32 {
        return Err(Error::Destination);
    }
    Ok(Endpoint {
        url: Secret::new(parsed.as_str()),
        id: Secret::new(id),
        query_values,
        headers: mcp_headers(mcp.get("headers"))?,
        key_hash: key_hash(key),
    })
}

fn matches_session(url: &Url, id: &str) -> bool {
    let Some(segments) = url.path_segments() else {
        return false;
    };
    let parts: Vec<_> = segments.filter(|segment| !segment.is_empty()).collect();
    parts.last() == Some(&"mcp") && parts.contains(&"tool_router") && parts.contains(&id)
}

fn mcp_headers(headers: Option<&Value>) -> Result<Vec<(&'static str, Secret)>, Error> {
    let Some(headers) = headers.filter(|value| !value.is_null()) else {
        return Ok(Vec::new());
    };
    let mut accepted = Vec::new();
    for (name, value) in headers.as_object().ok_or(Error::Protocol)? {
        // A project-key session needs only authentication headers. Allowing routing or
        // transport headers from this response could change where the credential goes.
        let name = match name.to_ascii_lowercase().as_str() {
            API_KEY => API_KEY,
            "authorization" => "authorization",
            _ => return Err(Error::Protocol),
        };
        let value = value
            .as_str()
            .filter(|value| {
                !value.is_empty()
                    && value.len() <= MAX_HEADER_BYTES
                    && value
                        .bytes()
                        .all(|byte| byte == b' ' || byte.is_ascii_graphic())
            })
            .ok_or(Error::Protocol)?;
        if accepted.iter().any(|(current, _)| *current == name) {
            return Err(Error::Protocol);
        }
        accepted.push((name, Secret::new(value)));
    }
    Ok(accepted)
}

async fn post(
    host: Host<'_>,
    url: &str,
    mut headers: Vec<(String, String)>,
    body: &Value,
    mcp: bool,
) -> Result<HttpResponse, Error> {
    headers.push(("content-type".to_owned(), "application/json".to_owned()));
    let request = HttpRequest {
        method: "POST".to_owned(),
        url: url.to_owned(),
        headers,
        body: Some(body.to_string().into_bytes()),
    };
    // The field connector host has the gateway's standard HTTP transport. Both host clients
    // refuse redirects, and the addresses passed here are fixed or matched to Composio above.
    let response = match host {
        Host::Connect(ctx) => ctx.http(request).await,
        Host::Runtime(ctx) => ctx.http_public(request).await,
    }
    .map_err(|_| Error::Transport)?;
    match response.status {
        200..=299 if response.body.len() <= MAX_RESPONSE_BYTES => Ok(response),
        200..=299 => Err(Error::ResponseSize),
        401 | 403 => Err(Error::Auth),
        404 | 410 if mcp => Err(Error::Expired),
        status => Err(Error::Http(status)),
    }
}
