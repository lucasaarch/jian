//! MCP Streamable HTTP over Jian's outbound host, scoped to a Tool Router endpoint.

use jian_plugin_api::{HttpResponse, Secret};
use jian_plugin_mcp::rpc::{
    PROTOCOL_VERSION, initialize_params, next_id, notification_body, request_body,
};
use serde_json::Value;

use crate::api::{Endpoint, Host};
use crate::error::Error;

pub(crate) struct Session {
    endpoint: Endpoint,
    transport_id: Option<Secret>,
    protocol: String,
}

impl Session {
    pub(crate) async fn initialize(
        host: Host<'_>,
        key: &Secret,
        endpoint: Endpoint,
    ) -> Result<Self, Error> {
        let id = next_id();
        let response = endpoint
            .post(
                host,
                key,
                &request_body(id, "initialize", &initialize_params()),
                headers(),
            )
            .await?;
        let result = decode(&response, id)?;
        let protocol = result
            .get("protocolVersion")
            .and_then(Value::as_str)
            .filter(|version| {
                matches!(
                    *version,
                    "2024-11-05" | "2025-03-26" | PROTOCOL_VERSION | "2025-11-25"
                )
            })
            .ok_or(Error::Protocol)?
            .to_owned();
        let transport_id = match header(&response, "mcp-session-id") {
            Some(id)
                if id.len() <= 1024
                    && !id.is_empty()
                    && id.bytes().all(|b| b.is_ascii_graphic()) =>
            {
                Some(Secret::new(id))
            }
            Some(_) => return Err(Error::Protocol),
            None => None,
        };
        let session = Self {
            endpoint,
            transport_id,
            protocol,
        };
        session
            .post(host, key, &notification_body("notifications/initialized"))
            .await?;
        Ok(session)
    }

    pub(crate) fn matches(&self, key: &Secret) -> bool {
        self.endpoint.matches(key)
    }

    pub(crate) async fn request(
        &self,
        host: Host<'_>,
        key: &Secret,
        method: &str,
        params: &Value,
    ) -> Result<Value, Error> {
        let id = next_id();
        let response = self
            .post(host, key, &request_body(id, method, params))
            .await?;
        decode(&response, id)
    }

    async fn post(
        &self,
        host: Host<'_>,
        key: &Secret,
        body: &Value,
    ) -> Result<HttpResponse, Error> {
        let mut headers = headers();
        headers.push(("mcp-protocol-version".to_owned(), self.protocol.clone()));
        if let Some(id) = &self.transport_id {
            headers.push(("mcp-session-id".to_owned(), id.expose().to_owned()));
        }
        self.endpoint.post(host, key, body, headers).await
    }

    pub(crate) fn sensitive_values<'a>(&'a self, key: &'a Secret) -> impl Iterator<Item = &'a str> {
        self.endpoint
            .sensitive_values()
            .chain(self.transport_id.iter().map(Secret::expose))
            .chain(std::iter::once(key.expose()))
    }
}

fn headers() -> Vec<(String, String)> {
    vec![(
        "accept".to_owned(),
        "application/json, text/event-stream".to_owned(),
    )]
}

fn header<'a>(response: &'a HttpResponse, name: &str) -> Option<&'a str> {
    response
        .headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

fn decode(response: &HttpResponse, id: u64) -> Result<Value, Error> {
    let stream = header(response, "content-type")
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("text/event-stream"));
    let message = if stream {
        let body = std::str::from_utf8(&response.body).map_err(|_| Error::Protocol)?;
        event_answer(body, id)
    } else {
        serde_json::from_slice(&response.body)
            .ok()
            .and_then(|value| take_matching(value, id))
    };
    let mut message = message.ok_or(Error::Protocol)?;
    if let Some(error) = message.get("error") {
        return Err(Error::Rpc(
            error
                .get("code")
                .and_then(Value::as_i64)
                .ok_or(Error::Protocol)?,
        ));
    }
    message
        .as_object_mut()
        .and_then(|message| message.remove("result"))
        .ok_or(Error::Protocol)
}

fn take_matching(value: Value, id: u64) -> Option<Value> {
    let matches = |message: &Value| {
        message.get("jsonrpc").and_then(Value::as_str) == Some("2.0")
            && message.get("id").and_then(Value::as_u64) == Some(id)
    };
    match value {
        Value::Array(batch) => batch.into_iter().find(matches),
        single => matches(&single).then_some(single),
    }
}

fn event_answer(body: &str, id: u64) -> Option<Value> {
    let body = body.replace("\r\n", "\n").replace('\r', "\n");
    body.split("\n\n").find_map(|event| {
        let data = event
            .lines()
            .filter_map(|line| line.strip_prefix("data:"))
            .map(|line| line.strip_prefix(' ').unwrap_or(line))
            .collect::<Vec<_>>()
            .join("\n");
        serde_json::from_str(&data)
            .ok()
            .and_then(|value| take_matching(value, id))
    })
}
