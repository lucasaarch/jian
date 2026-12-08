use std::collections::BTreeMap;

use jian_plugin_api::{AccountContext, AppleMailEndpoint, ConnectContext, PluginError, ToolError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader, DuplexStream};

const MAX_RESPONSE: usize = 512 * 1024;
const MAX_LITERAL: usize = 256 * 1024;
const MAX_RESULTS: usize = 50;

#[derive(Serialize, Deserialize)]
struct MessageRef {
    mailbox: String,
    uid_validity: u64,
    uid: u32,
}

struct Response {
    lines: Vec<String>,
    literals: Vec<Vec<u8>>,
}

struct Imap {
    io: BufReader<DuplexStream>,
    sequence: u32,
}

impl Imap {
    async fn connect(stream: DuplexStream, email: &str, password: &str) -> Result<Self, String> {
        let mut client = Self {
            io: BufReader::new(stream),
            sequence: 0,
        };
        let greeting = client.line().await?;
        if !greeting.starts_with("* OK") {
            return Err("iCloud Mail rejected the connection".into());
        }
        let response = client
            .command(&format!("LOGIN {} {}", quote(email)?, quote(password)?))
            .await?;
        if !response.status_ok() {
            return Err("Apple Account authentication failed".into());
        }
        Ok(client)
    }

    async fn line(&mut self) -> Result<String, String> {
        let line = read_bounded_line(&mut self.io, 8192).await?;
        Ok(String::from_utf8_lossy(&line).trim_end().to_owned())
    }

    async fn command(&mut self, command: &str) -> Result<Response, String> {
        self.sequence += 1;
        let tag = format!("J{:04}", self.sequence);
        self.io
            .get_mut()
            .write_all(format!("{tag} {command}\r\n").as_bytes())
            .await
            .map_err(|_| "iCloud Mail connection failed")?;
        let mut response = Response {
            lines: Vec::new(),
            literals: Vec::new(),
        };
        let mut total = 0usize;
        loop {
            let bytes = read_bounded_line(&mut self.io, 8192).await?;
            if bytes.is_empty() {
                return Err("iCloud Mail closed the connection".into());
            }
            total = total.saturating_add(bytes.len());
            if total > MAX_RESPONSE {
                return Err("iCloud Mail response exceeded the size limit".into());
            }
            let line = String::from_utf8_lossy(&bytes).trim_end().to_owned();
            if let Some(length) = literal_size(&line) {
                if length > MAX_LITERAL || total.saturating_add(length) > MAX_RESPONSE {
                    return Err("iCloud Mail message exceeded the size limit".into());
                }
                let mut literal = vec![0; length];
                self.io
                    .read_exact(&mut literal)
                    .await
                    .map_err(|_| "iCloud Mail message was incomplete")?;
                total += length;
                response.literals.push(literal);
            }
            let done = line.starts_with(&format!("{tag} "));
            response.lines.push(line);
            if done {
                break;
            }
            if response.lines.len() > 200 {
                return Err("iCloud Mail returned too many response lines".into());
            }
        }
        Ok(response)
    }

    async fn select(&mut self, mailbox: &str) -> Result<u64, String> {
        let response = self.command(&format!("SELECT {}", quote(mailbox)?)).await?;
        if !response.status_ok() {
            return Err("that mailbox is unavailable".into());
        }
        response
            .lines
            .iter()
            .find_map(|line| {
                let upper = line.to_ascii_uppercase();
                upper
                    .find("UIDVALIDITY ")
                    .and_then(|at| line[at + 12..].split(|c: char| !c.is_ascii_digit()).next())
                    .and_then(|s| s.parse().ok())
            })
            .ok_or_else(|| "iCloud Mail did not identify the mailbox version".into())
    }

    async fn ensure_ref(&mut self, reference: &MessageRef) -> Result<(), String> {
        let current = self.select(&reference.mailbox).await?;
        if current != reference.uid_validity {
            return Err("this message reference is stale; search the mailbox again".into());
        }
        Ok(())
    }

    async fn logout(&mut self) {
        let _ = self.command("LOGOUT").await;
    }
}

async fn read_bounded_line(
    reader: &mut BufReader<DuplexStream>,
    limit: usize,
) -> Result<Vec<u8>, String> {
    let mut line = Vec::with_capacity(128);
    loop {
        let byte = reader
            .read_u8()
            .await
            .map_err(|_| "iCloud Mail connection failed")?;
        line.push(byte);
        if line.len() > limit {
            return Err("iCloud Mail returned an oversized response".into());
        }
        if byte == b'\n' {
            return Ok(line);
        }
    }
}

impl Response {
    fn status_ok(&self) -> bool {
        self.lines
            .last()
            .is_some_and(|line| line.to_ascii_uppercase().contains(" OK "))
    }
}

fn literal_size(line: &str) -> Option<usize> {
    let end = line.rfind('}')?;
    let start = line[..end].rfind('{')?;
    line[start + 1..end].trim_end_matches('+').parse().ok()
}

fn quote(value: &str) -> Result<String, String> {
    if value.len() > 1024 || value.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err("the email value contains unsupported characters".into());
    }
    Ok(format!(
        "\"{}\"",
        value.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}

fn parse_ref(value: &str) -> Result<MessageRef, ToolError> {
    if value.len() > 4096 {
        return Err(ToolError::new("the message reference is invalid"));
    }
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, value)
        .map_err(|_| ToolError::new("the message reference is invalid"))?;
    serde_json::from_slice(&bytes).map_err(|_| ToolError::new("the message reference is invalid"))
}

fn make_ref(mailbox: &str, validity: u64, uid: u32) -> Result<String, String> {
    let data = serde_json::to_vec(&MessageRef {
        mailbox: mailbox.to_owned(),
        uid_validity: validity,
        uid,
    })
    .map_err(|_| "could not encode message reference")?;
    Ok(base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        data,
    ))
}

fn arg_text<'a>(input: &'a Value, key: &str) -> Result<&'a str, ToolError> {
    input
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::new(format!("`{key}` must be text")))
}

fn limit(input: &Value) -> usize {
    input
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(20)
        .clamp(1, MAX_RESULTS as u64) as usize
}

async fn session(ctx: &AccountContext<'_>, email: &str, password: &str) -> Result<Imap, String> {
    let stream = ctx
        .apple_mail_stream(AppleMailEndpoint::Imap)
        .await
        .map_err(|_| "iCloud Mail could not be reached")?;
    Imap::connect(stream, email, password).await
}

pub async fn validate(ctx: &AccountContext<'_>, email: &str, password: &str) -> Result<(), String> {
    let mut client = session(ctx, email, password).await?;
    client.select("INBOX").await?;
    client.logout().await;
    Ok(())
}

pub async fn validate_connect(
    ctx: &ConnectContext<'_>,
    email: &str,
    password: &str,
) -> Result<(), PluginError> {
    let stream = ctx.apple_mail_stream(AppleMailEndpoint::Imap).await?;
    let mut client = Imap::connect(stream, email, password)
        .await
        .map_err(|reason| super::invalid(reason))?;
    client.select("INBOX").await.map_err(super::invalid)?;
    client.logout().await;
    Ok(())
}

async fn search_uids(client: &mut Imap, query: Option<&str>) -> Result<Vec<u32>, String> {
    let command = match query {
        Some(query) => format!("UID SEARCH CHARSET UTF-8 TEXT {}", quote(query)?),
        None => "UID SEARCH ALL".to_owned(),
    };
    let response = client.command(&command).await?;
    if !response.status_ok() {
        return Err("iCloud Mail could not search this mailbox".into());
    }
    let uids = response
        .lines
        .iter()
        .find_map(|line| line.strip_prefix("* SEARCH "))
        .map(|line| {
            line.split_whitespace()
                .filter_map(|uid| uid.parse::<u32>().ok())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Ok(uids.into_iter().rev().take(MAX_RESULTS).collect())
}

async fn summaries(
    client: &mut Imap,
    mailbox: &str,
    validity: u64,
    uids: &[u32],
) -> Result<Value, String> {
    let mut output = Vec::new();
    for uid in uids {
        let response = client.command(&format!("UID FETCH {uid} (UID FLAGS BODY.PEEK[HEADER.FIELDS (SUBJECT FROM DATE MESSAGE-ID)])")).await?;
        if !response.status_ok() {
            continue;
        }
        let headers = response
            .literals
            .first()
            .map(|bytes| String::from_utf8_lossy(bytes))
            .unwrap_or_default();
        let fields = parse_headers(&headers);
        output.push(json!({
            "ref": make_ref(mailbox, validity, *uid)?, "uid": uid,
            "subject": fields.get("subject"), "from": fields.get("from"), "date": fields.get("date"),
            "messageId": fields.get("message-id")
        }));
    }
    Ok(json!({"mailbox": mailbox, "messages": output}))
}

fn parse_headers(raw: &str) -> BTreeMap<String, String> {
    let mut values: BTreeMap<String, String> = BTreeMap::new();
    let mut last: Option<String> = None;
    for line in raw.lines() {
        if line.starts_with([' ', '\t']) {
            if let Some(key) = &last {
                if let Some(value) = values.get_mut(key) {
                    value.push(' ');
                    value.push_str(line.trim());
                }
            }
        } else if let Some((key, value)) = line.split_once(':') {
            let key = key.to_ascii_lowercase();
            values.insert(key.clone(), value.trim().chars().take(998).collect());
            last = Some(key);
        }
    }
    values
}

pub async fn list(
    ctx: &AccountContext<'_>,
    email: &str,
    password: &str,
    input: &Value,
) -> Result<String, ToolError> {
    let mailbox = input
        .get("mailbox")
        .and_then(Value::as_str)
        .unwrap_or("INBOX");
    let mut client = session(ctx, email, password)
        .await
        .map_err(ToolError::new)?;
    let validity = client.select(mailbox).await.map_err(ToolError::new)?;
    let mut uids = search_uids(&mut client, None)
        .await
        .map_err(ToolError::new)?;
    uids.truncate(limit(input));
    let out = summaries(&mut client, mailbox, validity, &uids)
        .await
        .map_err(ToolError::new)?;
    client.logout().await;
    Ok(out.to_string())
}

pub async fn search(
    ctx: &AccountContext<'_>,
    email: &str,
    password: &str,
    input: &Value,
) -> Result<String, ToolError> {
    let mailbox = input
        .get("mailbox")
        .and_then(Value::as_str)
        .unwrap_or("INBOX");
    let query = arg_text(input, "query")?;
    if query.is_empty() || query.len() > 180 || query.chars().any(char::is_control) {
        return Err(ToolError::new(
            "the search query must be plain text up to 180 characters",
        ));
    }
    let mut client = session(ctx, email, password)
        .await
        .map_err(ToolError::new)?;
    let validity = client.select(mailbox).await.map_err(ToolError::new)?;
    let mut uids = search_uids(&mut client, Some(query))
        .await
        .map_err(ToolError::new)?;
    uids.truncate(limit(input));
    let out = summaries(&mut client, mailbox, validity, &uids)
        .await
        .map_err(ToolError::new)?;
    client.logout().await;
    Ok(out.to_string())
}

pub async fn fetch(
    ctx: &AccountContext<'_>,
    email: &str,
    password: &str,
    input: &Value,
) -> Result<String, ToolError> {
    let reference = parse_ref(arg_text(input, "ref")?)?;
    let mut client = session(ctx, email, password)
        .await
        .map_err(ToolError::new)?;
    client
        .ensure_ref(&reference)
        .await
        .map_err(ToolError::new)?;
    let response = client
        .command(&format!(
            "UID FETCH {} (UID BODY.PEEK[HEADER] BODY.PEEK[TEXT]<0.{}>)",
            reference.uid,
            super::MAX_BODY_CHARS
        ))
        .await
        .map_err(ToolError::new)?;
    if !response.status_ok() {
        return Err(ToolError::new("message was not found"));
    }
    let headers = response
        .literals
        .first()
        .map(|b| String::from_utf8_lossy(b))
        .unwrap_or_default();
    let body = response
        .literals
        .get(1)
        .map(|b| String::from_utf8_lossy(b))
        .unwrap_or_default();
    let out = json!({"ref": arg_text(input,"ref")?, "headers": parse_headers(&headers), "body": body.chars().take(super::MAX_BODY_CHARS).collect::<String>(), "untrustedContent": true});
    client.logout().await;
    Ok(out.to_string())
}

pub async fn set_read(
    ctx: &AccountContext<'_>,
    email: &str,
    password: &str,
    input: &Value,
) -> Result<String, ToolError> {
    let reference = parse_ref(arg_text(input, "ref")?)?;
    let read = input
        .get("read")
        .and_then(Value::as_bool)
        .ok_or_else(|| ToolError::new("`read` must be a boolean"))?;
    let mut client = session(ctx, email, password)
        .await
        .map_err(ToolError::new)?;
    client
        .ensure_ref(&reference)
        .await
        .map_err(ToolError::new)?;
    let op = if read {
        "+FLAGS.SILENT"
    } else {
        "-FLAGS.SILENT"
    };
    let response = client
        .command(&format!("UID STORE {} {op} (\\Seen)", reference.uid))
        .await
        .map_err(ToolError::new)?;
    client.logout().await;
    if !response.status_ok() {
        return Err(ToolError::new("message read state could not be changed"));
    }
    Ok(json!({"updated":true}).to_string())
}

pub async fn move_message(
    ctx: &AccountContext<'_>,
    email: &str,
    password: &str,
    input: &Value,
) -> Result<String, ToolError> {
    let reference = parse_ref(arg_text(input, "ref")?)?;
    let destination = arg_text(input, "destination")?;
    let mut client = session(ctx, email, password)
        .await
        .map_err(ToolError::new)?;
    client
        .ensure_ref(&reference)
        .await
        .map_err(ToolError::new)?;
    let response = client
        .command(&format!(
            "UID MOVE {} {}",
            reference.uid,
            quote(destination).map_err(ToolError::new)?
        ))
        .await
        .map_err(ToolError::new)?;
    client.logout().await;
    if !response.status_ok() {
        return Err(ToolError::new(
            "message could not be moved; the server may not support MOVE",
        ));
    }
    Ok(json!({"moved":true,"destination":destination}).to_string())
}
