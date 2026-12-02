//! How a message's parts are kept in `messages.parts` and read back.

use crate::StoreError;
use jian_core::{FileKind, MessagePart};

/// How the parts are kept in `messages.parts`.
pub(crate) fn encode_parts(parts: &[MessagePart]) -> String {
    let list: Vec<serde_json::Value> = parts
        .iter()
        .map(|part| match part {
            MessagePart::Text(text) => serde_json::json!({ "type": "text", "text": text }),
            MessagePart::ToolCall { id, name, input } => serde_json::json!({
                "type": "tool_call",
                "id": id,
                "name": name,
                "input": serde_json::from_str::<serde_json::Value>(input)
                    .unwrap_or_else(|_| serde_json::Value::String(input.clone())),
            }),
            MessagePart::ToolResult {
                id,
                text,
                is_error,
                ms,
            } => serde_json::json!({
                "type": "tool_result",
                "id": id,
                "text": text,
                "is_error": is_error,
                "ms": ms,
            }),
            MessagePart::File {
                id,
                name,
                mime,
                size,
                kind,
            } => serde_json::json!({
                "type": "file",
                "id": id,
                "name": name,
                "mime": mime,
                "size": size,
                "kind": kind.as_str(),
            }),
            MessagePart::Legacy { kind, json } => serde_json::json!({
                "type": "legacy",
                "kind": kind,
                "data": serde_json::from_str::<serde_json::Value>(json)
                    .unwrap_or_else(|_| serde_json::Value::String(json.clone())),
            }),
        })
        .collect();
    serde_json::Value::Array(list).to_string()
}

pub(crate) fn decode_parts(text: &str) -> Result<Vec<MessagePart>, StoreError> {
    const BAD: StoreError = StoreError::InvalidWorkspace("a stored message has unreadable parts");
    let value: serde_json::Value = serde_json::from_str(text).map_err(|_| BAD)?;
    let list = value.as_array().ok_or(BAD)?;
    list.iter()
        .map(|part| match part.get("type").and_then(|t| t.as_str()) {
            Some("text") => part
                .get("text")
                .and_then(|t| t.as_str())
                .map(|t| MessagePart::Text(t.to_owned()))
                .ok_or(BAD),
            Some("tool_call") => Ok(MessagePart::ToolCall {
                id: str_field(part, "id").ok_or(BAD)?,
                name: str_field(part, "name").ok_or(BAD)?,
                input: part.get("input").map(ToString::to_string).ok_or(BAD)?,
            }),
            Some("tool_result") => Ok(MessagePart::ToolResult {
                id: str_field(part, "id").ok_or(BAD)?,
                text: str_field(part, "text").ok_or(BAD)?,
                is_error: part
                    .get("is_error")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false),
                ms: part.get("ms").and_then(serde_json::Value::as_u64),
            }),
            Some("file") => Ok(MessagePart::File {
                id: str_field(part, "id").ok_or(BAD)?,
                name: str_field(part, "name").ok_or(BAD)?,
                mime: str_field(part, "mime").ok_or(BAD)?,
                size: part
                    .get("size")
                    .and_then(serde_json::Value::as_u64)
                    .ok_or(BAD)?,
                kind: FileKind::parse(&str_field(part, "kind").ok_or(BAD)?),
            }),
            Some("legacy") => Ok(MessagePart::Legacy {
                kind: part
                    .get("kind")
                    .and_then(|k| k.as_str())
                    .unwrap_or("unknown")
                    .to_owned(),
                json: part
                    .get("data")
                    .map(ToString::to_string)
                    .unwrap_or_default(),
            }),
            _ => Err(BAD),
        })
        .collect()
}

fn str_field(part: &serde_json::Value, key: &str) -> Option<String> {
    part.get(key)
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
}
