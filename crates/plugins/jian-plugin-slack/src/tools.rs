//! Tool definitions and bounded inputs for Slack conversations and people.

use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Value, json};

use crate::{api, error::SlackError};

fn def(name: &'static str, description: &'static str, schema: Value, read_only: bool) -> ToolDef {
    ToolDef {
        name,
        description: description.to_owned(),
        input_schema: schema,
        read_only,
        machine: false,
        keywords: &[],
    }
}

pub(crate) fn defs() -> Vec<ToolDef> {
    vec![
        def(
            "list_channels",
            "List channels visible to the connected Slack bot. Returns one bounded page and a cursor when more channels exist.",
            json!({"type":"object","properties":{"limit":{"type":"integer","minimum":1,"maximum":200},"cursor":{"type":"string","maxLength":1000}}}),
            true,
        ),
        def(
            "read_messages",
            "Read the latest messages in a Slack channel the bot can access.",
            json!({"type":"object","required":["channel_id"],"properties":{"channel_id":{"type":"string","maxLength":80},"limit":{"type":"integer","minimum":1,"maximum":100}}}),
            true,
        ),
        def(
            "read_thread",
            "Read replies to a Slack message thread, including its parent message.",
            json!({"type":"object","required":["channel_id","thread_ts"],"properties":{"channel_id":{"type":"string","maxLength":80},"thread_ts":{"type":"string","maxLength":32},"limit":{"type":"integer","minimum":1,"maximum":100}}}),
            true,
        ),
        def(
            "list_users",
            "List Slack workspace members visible to the connected bot.",
            json!({"type":"object","properties":{"limit":{"type":"integer","minimum":1,"maximum":200},"cursor":{"type":"string","maxLength":1000}}}),
            true,
        ),
        def(
            "send_message",
            "Post a message to a Slack channel. Use a thread timestamp to reply in a thread.",
            json!({"type":"object","required":["channel_id","text"],"properties":{"channel_id":{"type":"string","maxLength":80},"text":{"type":"string","minLength":1,"maxLength":40000},"thread_ts":{"type":"string","maxLength":32}}}),
            false,
        ),
    ]
}

pub(crate) async fn call(
    ctx: &AccountContext<'_>,
    token: &Secret,
    tool: &str,
    input: &Value,
) -> Result<Value, ToolError> {
    let result = match tool {
        "list_channels" => {
            let limit = limit(input, 200, 200)?;
            let cursor = optional_text(input, "cursor", 1000)?;
            let mut params = vec![
                ("limit", limit.as_str()),
                ("types", "public_channel,private_channel"),
            ];
            if let Some(ref cursor) = cursor {
                params.push(("cursor", cursor));
            }
            api::get(ctx, token, "conversations.list", &params).await?
        }
        "read_messages" => {
            let channel = identifier(input, "channel_id")?;
            let limit = limit(input, 100, 100)?;
            api::get(
                ctx,
                token,
                "conversations.history",
                &[("channel", &channel), ("limit", &limit)],
            )
            .await?
        }
        "read_thread" => {
            let channel = identifier(input, "channel_id")?;
            let ts = timestamp(input, "thread_ts")?;
            let limit = limit(input, 100, 100)?;
            api::get(
                ctx,
                token,
                "conversations.replies",
                &[("channel", &channel), ("ts", &ts), ("limit", &limit)],
            )
            .await?
        }
        "list_users" => {
            let limit = limit(input, 200, 200)?;
            let cursor = optional_text(input, "cursor", 1000)?;
            let mut params = vec![("limit", limit.as_str())];
            if let Some(ref cursor) = cursor {
                params.push(("cursor", cursor));
            }
            api::get(ctx, token, "users.list", &params).await?
        }
        "send_message" => {
            let channel = identifier(input, "channel_id")?;
            let text = required_text(input, "text", 40_000)?;
            let thread = optional_text(input, "thread_ts", 32)?;
            let mut body = json!({"channel":channel,"text":text});
            if let Some(thread) = thread {
                validate_timestamp(&thread)?;
                body["thread_ts"] = Value::String(thread);
            }
            api::post(ctx, token, "chat.postMessage", body).await?
        }
        _ => return Err(ToolError::new(format!("there is no Slack tool `{tool}`"))),
    };
    Ok(result)
}

fn required_text<'a>(
    input: &'a Value,
    key: &'static str,
    max: usize,
) -> Result<&'a str, SlackError> {
    input
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| {
            !text.trim().is_empty() && text.chars().count() <= max && !text.contains('\0')
        })
        .ok_or(SlackError::Input(
            "a required text field is missing or too long",
        ))
}

fn optional_text(
    input: &Value,
    key: &'static str,
    max: usize,
) -> Result<Option<String>, SlackError> {
    let Some(value) = input.get(key) else {
        return Ok(None);
    };
    let text = value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty() && text.len() <= max && !text.contains('\0'))
        .ok_or(SlackError::Input("an optional text field is invalid"))?;
    Ok(Some(text.to_owned()))
}

fn identifier(input: &Value, key: &'static str) -> Result<String, SlackError> {
    let value = required_text(input, key, 80)?.trim();
    if value.len() >= 2 && value.bytes().all(|b| b.is_ascii_alphanumeric()) {
        Ok(value.to_owned())
    } else {
        Err(SlackError::Input(
            "a Slack channel ID must contain only letters and numbers",
        ))
    }
}

fn timestamp(input: &Value, key: &'static str) -> Result<String, SlackError> {
    let value = required_text(input, key, 32)?.trim();
    validate_timestamp(value)?;
    Ok(value.to_owned())
}

fn validate_timestamp(value: &str) -> Result<(), SlackError> {
    let valid = value.split_once('.').is_some_and(|(seconds, fraction)| {
        !seconds.is_empty()
            && !fraction.is_empty()
            && seconds.bytes().all(|b| b.is_ascii_digit())
            && fraction.bytes().all(|b| b.is_ascii_digit())
    });
    if value.len() <= 32 && valid {
        Ok(())
    } else {
        Err(SlackError::Input("a Slack message timestamp is invalid"))
    }
}

fn limit(input: &Value, default: u64, max: u64) -> Result<String, SlackError> {
    match input.get("limit") {
        None => Ok(default.to_string()),
        Some(value) => value
            .as_u64()
            .filter(|n| (1..=max).contains(n))
            .map(|n| n.to_string())
            .ok_or(SlackError::Input("limit is outside the allowed range")),
    }
}
