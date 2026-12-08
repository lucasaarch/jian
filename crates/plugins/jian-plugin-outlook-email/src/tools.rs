//! Bounded Outlook mailbox search, reading and explicit sending.

use jian_plugin_api::{AccountContext, ToolDef, ToolError};
use serde_json::{Value, json};
use url::Url;

use crate::{
    api::{self, GRAPH},
    error::OutlookError,
    oauth,
};

const MAX_BODY: usize = 100_000;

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

pub(crate) fn definitions() -> Vec<ToolDef> {
    vec![
        def(
            "list_messages",
            "List recent messages in the connected Outlook mailbox.",
            json!({"type":"object","properties":{"limit":{"type":"integer","minimum":1,"maximum":50}}}),
            true,
        ),
        def(
            "search_messages",
            "Search messages by words or phrases in the connected Outlook mailbox.",
            json!({"type":"object","required":["query"],"properties":{"query":{"type":"string","minLength":1,"maxLength":500},"limit":{"type":"integer","minimum":1,"maximum":50}}}),
            true,
        ),
        def(
            "get_message",
            "Read one Outlook message, including its body and recipients.",
            json!({"type":"object","required":["message_id"],"properties":{"message_id":{"type":"string","minLength":1,"maxLength":512}}}),
            true,
        ),
        def(
            "send_email",
            "Send an email from the connected Outlook mailbox. Sends immediately; use only after the user clearly requests sending.",
            json!({"type":"object","required":["to","subject","body"],"properties":{"to":{"type":"array","minItems":1,"maxItems":10,"items":{"type":"string","format":"email","maxLength":320}},"subject":{"type":"string","maxLength":500},"body":{"type":"string","maxLength":100_000},"content_type":{"type":"string","enum":["text","html"]}}}),
            false,
        ),
    ]
}

pub(crate) async fn call(
    ctx: &AccountContext<'_>,
    tool: &str,
    input: &Value,
) -> Result<Value, ToolError> {
    let token = oauth::bearer(ctx, None)
        .await
        .map_err(|e| ToolError::new(e.to_string()))?;
    match tool {
        "list_messages" => list(ctx, &token, input).await,
        "search_messages" => search(ctx, &token, input).await,
        "get_message" => get(ctx, &token, input).await,
        "send_email" => send(ctx, &token, input).await,
        _ => Err(ToolError::new("This Outlook Email tool is not available.")),
    }
}

async fn list(ctx: &AccountContext<'_>, token: &str, input: &Value) -> Result<Value, ToolError> {
    let limit = limit(input)?;
    let mut url = Url::parse(&format!("{GRAPH}/me/messages")).map_err(|_| invalid())?;
    url.query_pairs_mut()
        .append_pair("$top", &limit.to_string())
        .append_pair("$orderby", "receivedDateTime desc")
        .append_pair(
            "$select",
            "id,subject,from,toRecipients,receivedDateTime,isRead,bodyPreview,webLink",
        );
    let (_, mut value) = api::request(ctx, token, "GET", url.into(), None, false)
        .await
        .map_err(tool_error)?;
    if let Some(items) = value["value"].as_array_mut() {
        for item in items {
            item["body"] = Value::Null;
        }
    }
    Ok(value)
}

async fn search(ctx: &AccountContext<'_>, token: &str, input: &Value) -> Result<Value, ToolError> {
    let query = text(input, "query", 500)?;
    if query.trim().is_empty() {
        return Err(ToolError::new("query must not be empty."));
    }
    let limit = limit(input)?;
    let mut url = Url::parse(&format!("{GRAPH}/me/messages")).map_err(|_| invalid())?;
    url.query_pairs_mut()
        .append_pair("$search", &format!("\"{}\"", query.replace('"', "")))
        .append_pair("$top", &limit.to_string())
        .append_pair(
            "$select",
            "id,subject,from,toRecipients,receivedDateTime,isRead,bodyPreview,webLink",
        );
    api::request(ctx, token, "GET", url.into(), None, true)
        .await
        .map(|(_, value)| value)
        .map_err(tool_error)
}

async fn get(ctx: &AccountContext<'_>, token: &str, input: &Value) -> Result<Value, ToolError> {
    let id = text(input, "message_id", 512)?;
    if id == "."
        || id == ".."
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'='))
    {
        return Err(ToolError::new(
            "message_id contains unsupported characters.",
        ));
    }
    let mut url = Url::parse(&format!("{GRAPH}/me/messages/")).map_err(|_| invalid())?;
    url.path_segments_mut()
        .map_err(|()| invalid())?
        .pop_if_empty()
        .push(id);
    url.query_pairs_mut().append_pair(
        "$select",
        "id,subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,body,webLink",
    );
    let (_, mut value) = api::request(ctx, token, "GET", url.into(), None, false)
        .await
        .map_err(tool_error)?;
    let content = value["body"]["content"].as_str().unwrap_or_default();
    if content.len() > MAX_BODY {
        let end = content
            .char_indices()
            .take_while(|(index, _)| *index < MAX_BODY)
            .map(|(index, ch)| index + ch.len_utf8())
            .last()
            .unwrap_or(0);
        value["body"]["content"] = Value::String(format!(
            "{}\n[Message body truncated by Jian.]",
            &content[..end]
        ));
    }
    Ok(value)
}

async fn send(ctx: &AccountContext<'_>, token: &str, input: &Value) -> Result<Value, ToolError> {
    let recipients = input["to"]
        .as_array()
        .filter(|values| !values.is_empty() && values.len() <= 10)
        .ok_or_else(|| ToolError::new("to must contain between 1 and 10 email addresses."))?;
    let mut to = Vec::with_capacity(recipients.len());
    for recipient in recipients {
        let address = recipient
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 320 && !s.contains('\r') && !s.contains('\n'))
            .ok_or_else(|| ToolError::new("Every recipient must be a valid email address."))?;
        let (local, domain) = address
            .split_once('@')
            .ok_or_else(|| ToolError::new("Every recipient must be a valid email address."))?;
        if local.is_empty()
            || domain.is_empty()
            || !domain.contains('.')
            || address.matches('@').count() != 1
            || address.chars().any(char::is_whitespace)
        {
            return Err(ToolError::new(
                "Every recipient must be a valid email address.",
            ));
        }
        to.push(json!({"emailAddress":{"address":address}}));
    }
    let subject = text(input, "subject", 500)?;
    let body = text(input, "body", MAX_BODY)?;
    if body.is_empty() {
        return Err(ToolError::new("body must not be empty."));
    }
    let content_type = match input["content_type"].as_str().unwrap_or("text") {
        "text" => "Text",
        "html" => "HTML",
        _ => return Err(ToolError::new("content_type must be text or html.")),
    };
    let payload = json!({"message":{"subject":subject,"body":{"contentType":content_type,"content":body},"toRecipients":to},"saveToSentItems":true});
    let (status, _) = api::request(
        ctx,
        token,
        "POST",
        format!("{GRAPH}/me/sendMail"),
        Some(payload),
        false,
    )
    .await
    .map_err(tool_error)?;
    if status != 202 {
        return Err(ToolError::new(
            "Microsoft Graph did not accept the email for processing.",
        ));
    }
    Ok(api::accepted())
}

fn limit(input: &Value) -> Result<u64, ToolError> {
    match input.get("limit").and_then(Value::as_u64).unwrap_or(20) {
        1..=50 => Ok(input.get("limit").and_then(Value::as_u64).unwrap_or(20)),
        _ => Err(ToolError::new("limit must be between 1 and 50.")),
    }
}

fn text<'a>(input: &'a Value, key: &str, max: usize) -> Result<&'a str, ToolError> {
    input
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| value.len() <= max)
        .ok_or_else(|| {
            ToolError::new(format!(
                "{key} must be text no longer than {max} characters."
            ))
        })
}

fn tool_error(error: OutlookError) -> ToolError {
    error.into()
}
fn invalid() -> ToolError {
    ToolError::new("The Outlook request could not be formed.")
}
