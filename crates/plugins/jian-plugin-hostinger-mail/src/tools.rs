//! Mailbox discovery, bounded message reads and explicit mailbox mutations.

use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Value, json};

use crate::{api, error::MailError};

const MAX_BODY: usize = 30_000;
const MAX_RECIPIENTS: usize = 25;
const MAX_RETURNED_TEXT: usize = 24_000;

fn definition(
    name: &'static str,
    description: &'static str,
    input_schema: Value,
    read_only: bool,
) -> ToolDef {
    ToolDef {
        name,
        description: description.to_owned(),
        input_schema,
        read_only,
        machine: false,
        keywords: &[],
    }
}

pub(crate) fn defs() -> Vec<ToolDef> {
    let mailbox =
        json!({"type":"string","minLength":3,"maxLength":80,"pattern":"^AC[A-Za-z0-9]+$"});
    let folder = json!({"type":"string","minLength":1,"maxLength":255});
    let uid = json!({"type":"integer","minimum":1});
    vec![
        definition(
            "list_mailboxes",
            "List mailbox resource IDs and addresses available to this API token.",
            json!({"type":"object","additionalProperties":false}),
            true,
        ),
        definition(
            "list_folders",
            "List folders and message counts in one Hostinger mailbox.",
            json!({"type":"object","required":["mailbox_resource_id"],"properties":{"mailbox_resource_id":mailbox,"page":{"type":"integer","minimum":1,"default":1},"per_page":{"type":"integer","minimum":1,"maximum":100,"default":50}},"additionalProperties":false}),
            true,
        ),
        definition(
            "list_messages",
            "List bounded message metadata from a mailbox folder. Use the returned UID together with its folder for later actions.",
            json!({"type":"object","required":["mailbox_resource_id"],"properties":{"mailbox_resource_id":mailbox,"folder":{"type":"string","default":"INBOX","maxLength":255},"page":{"type":"integer","minimum":1,"default":1},"per_page":{"type":"integer","minimum":1,"maximum":100,"default":25},"sort":{"type":"string","enum":["-uid","uid","-date","date"],"default":"-uid"}},"additionalProperties":false}),
            true,
        ),
        definition(
            "search_messages",
            "Search messages by text in one mailbox folder. Returns bounded metadata; retrieve body text separately when needed.",
            json!({"type":"object","required":["mailbox_resource_id","query"],"properties":{"mailbox_resource_id":mailbox,"folder":{"type":"string","default":"INBOX","maxLength":255},"query":{"type":"string","minLength":1,"maxLength":1024},"page":{"type":"integer","minimum":1,"default":1},"per_page":{"type":"integer","minimum":1,"maximum":100,"default":25}},"additionalProperties":false}),
            true,
        ),
        definition(
            "get_message",
            "Read the headers and metadata for one message by folder and UID.",
            json!({"type":"object","required":["mailbox_resource_id","folder","uid"],"properties":{"mailbox_resource_id":mailbox,"folder":folder,"uid":uid},"additionalProperties":false}),
            true,
        ),
        definition(
            "get_message_text",
            "Read the plain-text and HTML content of one message. The returned content is capped at 24,000 characters.",
            json!({"type":"object","required":["mailbox_resource_id","folder","uid"],"properties":{"mailbox_resource_id":mailbox,"folder":folder,"uid":uid},"additionalProperties":false}),
            true,
        ),
        definition(
            "send_email",
            "Send a plain-text email from a mailbox. Sending contacts recipients and must match the owner's explicit request.",
            json!({"type":"object","required":["mailbox_resource_id","to","subject","text"],"properties":{"mailbox_resource_id":mailbox,"to":{"type":"array","items":{"type":"string","format":"email","maxLength":320},"minItems":1,"maxItems":25},"cc":{"type":"array","items":{"type":"string","format":"email","maxLength":320},"maxItems":25},"bcc":{"type":"array","items":{"type":"string","format":"email","maxLength":320},"maxItems":25},"subject":{"type":"string","maxLength":998},"text":{"type":"string","maxLength":30000}},"additionalProperties":false}),
            false,
        ),
        definition(
            "set_message_read",
            "Mark one message as read or unread.",
            json!({"type":"object","required":["mailbox_resource_id","folder","uid","read"],"properties":{"mailbox_resource_id":mailbox,"folder":folder,"uid":uid,"read":{"type":"boolean"}},"additionalProperties":false}),
            false,
        ),
        definition(
            "move_message",
            "Move one message to another folder.",
            json!({"type":"object","required":["mailbox_resource_id","folder","uid","target_folder"],"properties":{"mailbox_resource_id":mailbox,"folder":folder,"uid":uid,"target_folder":folder},"additionalProperties":false}),
            false,
        ),
        definition(
            "delete_message",
            "Permanently delete one message from a mailbox folder.",
            json!({"type":"object","required":["mailbox_resource_id","folder","uid"],"properties":{"mailbox_resource_id":mailbox,"folder":folder,"uid":uid},"additionalProperties":false}),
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
    let mailbox = || mailbox(input);
    let result = match tool {
        "list_mailboxes" => api::mailboxes(ctx, token).await?,
        "list_folders" => {
            let (page, per_page) = pagination(input)?;
            api::request(
                ctx,
                token,
                "GET",
                &format!(
                    "/mailboxes/{}/folders?page={page}&perPage={per_page}",
                    mailbox()?
                ),
                None,
            )
            .await?
        }
        "list_messages" => {
            let (page, per_page) = pagination(input)?;
            let folder = folder(input, "folder", "INBOX")?;
            let sort = match input.get("sort").and_then(Value::as_str).unwrap_or("-uid") {
                "-uid" | "uid" | "-date" | "date" => {
                    input.get("sort").and_then(Value::as_str).unwrap_or("-uid")
                }
                _ => return Err(MailError::Input("sort is not supported").into()),
            };
            api::request(
                ctx,
                token,
                "GET",
                &format!(
                    "/mailboxes/{}/folders/{}/messages?page={page}&perPage={per_page}&sort={sort}",
                    mailbox()?,
                    encode_segment(&folder)
                ),
                None,
            )
            .await?
        }
        "search_messages" => {
            let (page, per_page) = pagination(input)?;
            let folder = folder(input, "folder", "INBOX")?;
            let query = string(input, "query", 1024)?;
            api::request(
                ctx,
                token,
                "POST",
                &format!("/mailboxes/{}/folders/{}/messages/search?page={page}&perPage={per_page}&sort=-uid", mailbox()?, encode_segment(&folder)),
                Some(json!({"text":query})),
            )
            .await?
        }
        "get_message" => {
            let folder = folder(input, "folder", "")?;
            let uid = uid(input)?;
            api::request(
                ctx,
                token,
                "GET",
                &format!(
                    "/mailboxes/{}/folders/{}/messages/{uid}",
                    mailbox()?,
                    encode_segment(&folder)
                ),
                None,
            )
            .await?
        }
        "get_message_text" => {
            let folder = folder(input, "folder", "")?;
            let uid = uid(input)?;
            let mut answer = api::request(
                ctx,
                token,
                "GET",
                &format!(
                    "/mailboxes/{}/folders/{}/messages/{uid}/text",
                    mailbox()?,
                    encode_segment(&folder)
                ),
                None,
            )
            .await?;
            cap_message_text(&mut answer);
            answer
        }
        "send_email" => {
            let to = recipients(input, "to", true)?;
            let cc = recipients(input, "cc", false)?;
            let bcc = recipients(input, "bcc", false)?;
            let subject = subject(input)?;
            let text = body_text(input)?;
            api::request(
                ctx,
                token,
                "POST",
                &format!("/mailboxes/{}/send", mailbox()?),
                Some(json!({"to":to,"cc":cc,"bcc":bcc,"subject":subject,"text":text})),
            )
            .await?;
            json!({"sent":true})
        }
        "set_message_read" => {
            let folder = folder(input, "folder", "")?;
            let uid = uid(input)?;
            let read = input
                .get("read")
                .and_then(Value::as_bool)
                .ok_or(MailError::Input("read must be a boolean"))?;
            let body = if read {
                json!({"addFlags":["\\Seen"]})
            } else {
                json!({"removeFlags":["\\Seen"]})
            };
            api::request(
                ctx,
                token,
                "PATCH",
                &format!(
                    "/mailboxes/{}/folders/{}/messages/{uid}",
                    mailbox()?,
                    encode_segment(&folder)
                ),
                Some(body),
            )
            .await?
        }
        "move_message" => {
            let source_folder = folder(input, "folder", "")?;
            let target = folder(input, "target_folder", "")?;
            let uid = uid(input)?;
            api::request(
                ctx,
                token,
                "POST",
                &format!(
                    "/mailboxes/{}/folders/{}/messages/{uid}/move",
                    mailbox()?,
                    encode_segment(&source_folder)
                ),
                Some(json!({"targetFolder":target})),
            )
            .await?
        }
        "delete_message" => {
            let folder = folder(input, "folder", "")?;
            let uid = uid(input)?;
            api::request(
                ctx,
                token,
                "DELETE",
                &format!(
                    "/mailboxes/{}/folders/{}/messages/{uid}",
                    mailbox()?,
                    encode_segment(&folder)
                ),
                None,
            )
            .await?;
            json!({"deleted":true})
        }
        _ => {
            return Err(ToolError::new(format!(
                "there is no Hostinger Mail tool `{tool}`"
            )));
        }
    };
    Ok(result)
}

fn mailbox(input: &Value) -> Result<String, MailError> {
    let id = string(input, "mailbox_resource_id", 80)?;
    if id.len() < 3
        || !id.starts_with("AC")
        || !id[2..].bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return Err(MailError::Input(
            "mailbox_resource_id must be a Hostinger AC resource ID",
        ));
    }
    Ok(id)
}

fn folder(input: &Value, key: &'static str, default: &str) -> Result<String, MailError> {
    let value = input
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or(default)
        .trim();
    if value.is_empty() || value.len() > 255 || value.chars().any(char::is_control) {
        return Err(MailError::Input(
            "folder must be a non-empty path up to 255 bytes",
        ));
    }
    Ok(value.to_owned())
}

fn uid(input: &Value) -> Result<u64, MailError> {
    input
        .get("uid")
        .and_then(Value::as_u64)
        .filter(|uid| *uid > 0)
        .ok_or(MailError::Input("uid must be a positive integer"))
}

fn pagination(input: &Value) -> Result<(u64, u64), MailError> {
    let page = input.get("page").and_then(Value::as_u64).unwrap_or(1);
    let per_page = input.get("per_page").and_then(Value::as_u64).unwrap_or(50);
    if page == 0 || per_page == 0 || per_page > 100 {
        return Err(MailError::Input(
            "page must be positive and per_page must be from 1 to 100",
        ));
    }
    Ok((page, per_page))
}

fn string(input: &Value, key: &'static str, max: usize) -> Result<String, MailError> {
    input
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| {
            !value.is_empty() && value.len() <= max && !value.chars().any(char::is_control)
        })
        .map(str::to_owned)
        .ok_or(MailError::Input(
            "a required text field is missing or invalid",
        ))
}

fn recipients(input: &Value, key: &'static str, required: bool) -> Result<Vec<String>, MailError> {
    let Some(value) = input.get(key) else {
        return if required {
            Err(MailError::Input("at least one recipient is required"))
        } else {
            Ok(Vec::new())
        };
    };
    let values = value
        .as_array()
        .filter(|items| items.len() <= MAX_RECIPIENTS)
        .ok_or(MailError::Input(
            "recipient fields must be arrays with at most 25 addresses",
        ))?;
    if required && values.is_empty() {
        return Err(MailError::Input("at least one recipient is required"));
    }
    values
        .iter()
        .map(|value| {
            let address = value
                .as_str()
                .map(str::trim)
                .filter(|address| {
                    address.len() <= 320
                        && address.contains('@')
                        && !address.chars().any(char::is_control)
                })
                .ok_or(MailError::Input("a recipient email address is invalid"))?;
            Ok(address.to_owned())
        })
        .collect()
}

fn subject(input: &Value) -> Result<String, MailError> {
    let value = string(input, "subject", 998)?;
    if value.contains('\r') || value.contains('\n') {
        return Err(MailError::Input("subject cannot contain line breaks"));
    }
    Ok(value)
}

fn body_text(input: &Value) -> Result<String, MailError> {
    input
        .get("text")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty() && value.len() <= MAX_BODY && !value.contains('\0'))
        .map(str::to_owned)
        .ok_or(MailError::Input(
            "email text must be non-empty and at most 30,000 bytes",
        ))
}

fn encode_segment(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn cap_message_text(value: &mut Value) {
    let Some(data) = value.get_mut("data") else {
        return;
    };
    for key in ["text", "html"] {
        if let Some(text) = data
            .get_mut(key)
            .and_then(|value| value.as_str())
            .map(str::to_owned)
        {
            if text.chars().count() > MAX_RETURNED_TEXT {
                let clipped = text.chars().take(MAX_RETURNED_TEXT).collect::<String>();
                data[key] = Value::String(format!("{clipped}\n[message content truncated]"));
            }
        }
    }
}
