//! Bounded Teams discovery, conversation reads and explicitly requested message sends.

use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Value, json};

use crate::{api, error::TeamsError};

const MAX_MESSAGE: usize = 20_000;

fn tool(name: &'static str, description: &'static str, schema: Value, read_only: bool) -> ToolDef {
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
        tool(
            "list_teams",
            "List teams the connected work account belongs to. Up to 50 per page.",
            json!({"type":"object","properties":{}}),
            true,
        ),
        tool(
            "list_channels",
            "List channels in a team by its exact Graph team ID. Up to 50 per page.",
            json!({"type":"object","required":["team_id"],"properties":{"team_id":{"type":"string","maxLength":512},"next_link":{"type":"string","maxLength":4096}}}),
            true,
        ),
        tool(
            "list_channel_messages",
            "Read up to 50 recent messages from a team channel. Replies are not included.",
            json!({"type":"object","required":["team_id","channel_id"],"properties":{"team_id":{"type":"string","maxLength":512},"channel_id":{"type":"string","maxLength":512},"top":{"type":"integer","minimum":1,"maximum":50},"next_link":{"type":"string","maxLength":4096}}}),
            true,
        ),
        tool(
            "list_chats",
            "List chats accessible to the signed-in work account. Up to 50 per page.",
            json!({"type":"object","properties":{"next_link":{"type":"string","maxLength":4096}}}),
            true,
        ),
        tool(
            "list_chat_messages",
            "Read up to 50 recent messages from an existing chat by its exact Graph chat ID.",
            json!({"type":"object","required":["chat_id"],"properties":{"chat_id":{"type":"string","maxLength":512},"top":{"type":"integer","minimum":1,"maximum":50},"next_link":{"type":"string","maxLength":4096}}}),
            true,
        ),
        tool(
            "send_channel_message",
            "Send a plain text message to a team channel.",
            json!({"type":"object","required":["team_id","channel_id","message"],"properties":{"team_id":{"type":"string","maxLength":512},"channel_id":{"type":"string","maxLength":512},"message":{"type":"string","maxLength":20000}}}),
            false,
        ),
        tool(
            "send_chat_message",
            "Send a plain text message to an existing Teams chat by its exact Graph chat ID.",
            json!({"type":"object","required":["chat_id","message"],"properties":{"chat_id":{"type":"string","maxLength":512},"message":{"type":"string","maxLength":20000}}}),
            false,
        ),
    ]
}

pub(crate) async fn call(
    ctx: &AccountContext<'_>,
    token: &Secret,
    name: &str,
    input: &Value,
) -> Result<Value, ToolError> {
    let answer = match name {
        "list_teams" => {
            let path = page_path(input, "/me/joinedTeams")?;
            api::json(ctx, token, "GET", &path, None).await?
        }
        "list_channels" => {
            let team = segment(input, "team_id")?;
            let path = page_path(
                input,
                &format!(
                    "/teams/{team}/channels?$top=50&$select=id,displayName,description,membershipType"
                ),
            )?;
            api::json(ctx, token, "GET", &path, None).await?
        }
        "list_channel_messages" => {
            let team = segment(input, "team_id")?;
            let channel = segment(input, "channel_id")?;
            let top = top(input)?;
            let path = page_path(
                input,
                &format!(
                    "/teams/{team}/channels/{channel}/messages?$top={top}&$select=id,createdDateTime,lastModifiedDateTime,from,subject,summary,body,replyToId"
                ),
            )?;
            api::json(ctx, token, "GET", &path, None).await?
        }
        "list_chats" => {
            let path = page_path(
                input,
                "/me/chats?$top=50&$select=id,topic,chatType,createdDateTime,lastUpdatedDateTime",
            )?;
            api::json(ctx, token, "GET", &path, None).await?
        }
        "list_chat_messages" => {
            let chat = segment(input, "chat_id")?;
            let top = top(input)?;
            let path = page_path(
                input,
                &format!(
                    "/chats/{chat}/messages?$top={top}&$select=id,createdDateTime,lastModifiedDateTime,from,subject,body,chatId"
                ),
            )?;
            api::json(ctx, token, "GET", &path, None).await?
        }
        "send_channel_message" => {
            let team = segment(input, "team_id")?;
            let channel = segment(input, "channel_id")?;
            let message = message(input)?;
            api::json(
                ctx,
                token,
                "POST",
                &format!("/teams/{team}/channels/{channel}/messages"),
                Some(json!({"body":{"contentType":"text","content":message}})),
            )
            .await?
        }
        "send_chat_message" => {
            let chat = segment(input, "chat_id")?;
            let message = message(input)?;
            api::json(
                ctx,
                token,
                "POST",
                &format!("/chats/{chat}/messages"),
                Some(json!({"body":{"contentType":"text","content":message}})),
            )
            .await?
        }
        _ => return Err(ToolError::new(format!("there is no Teams tool `{name}`"))),
    };
    Ok(answer)
}

fn segment(input: &Value, key: &'static str) -> Result<String, TeamsError> {
    let value = input
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty() && value.len() <= 512)
        .ok_or(TeamsError::Input("a Graph ID is missing or too long"))?;
    if value.chars().any(char::is_control)
        || value.contains('/')
        || value.contains('?')
        || value.contains('#')
    {
        return Err(TeamsError::Input("a Graph ID contains invalid characters"));
    }
    Ok(encode_segment(value))
}

fn encode_segment(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~:@".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            use std::fmt::Write as _;
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

fn page_path(input: &Value, base: &str) -> Result<String, TeamsError> {
    match input.get("next_link").and_then(Value::as_str) {
        Some(next) => {
            if next.len() > 4096 {
                return Err(TeamsError::Input("next_link is too long"));
            }
            Ok(next.to_owned())
        }
        None => Ok(base.to_owned()),
    }
}

fn top(input: &Value) -> Result<u64, TeamsError> {
    input
        .get("top")
        .and_then(Value::as_u64)
        .map_or(Ok(25), |top| {
            (1..=50)
                .contains(&top)
                .then_some(top)
                .ok_or(TeamsError::Input("top must be from 1 to 50"))
        })
}

fn message(input: &Value) -> Result<&str, TeamsError> {
    input
        .get("message")
        .and_then(Value::as_str)
        .filter(|message| !message.trim().is_empty() && message.len() <= MAX_MESSAGE)
        .ok_or(TeamsError::Input("message is empty or too long"))
}
