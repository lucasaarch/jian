use std::fmt::Write as _;

use base64::{Engine, engine::general_purpose::STANDARD};
use jian_plugin_api::{AccountContext, AppleMailEndpoint, ToolError};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};

const MAX_MESSAGE_BYTES: usize = 64 * 1024;

fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str, ToolError> {
    input
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::new(format!("`{key}` must be text")))
}

fn address(value: &str) -> Result<&str, ToolError> {
    let value = value.trim();
    let (local, domain) = value
        .split_once('@')
        .ok_or_else(|| ToolError::new("the email address is invalid"))?;
    if value.len() > 254
        || local.is_empty()
        || domain.is_empty()
        || !value.is_ascii()
        || value.bytes().any(|b| {
            b <= 0x20
                || b == 0x7f
                || matches!(
                    b,
                    b'<' | b'>' | b'(' | b')' | b',' | b';' | b':' | b'\\' | b'"'
                )
        })
        || domain.contains('@')
        || !domain.contains('.')
        || domain.split('.').any(|label| {
            label.is_empty()
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
    {
        return Err(ToolError::new("the email address is invalid"));
    }
    Ok(value)
}

fn header(value: &str, limit: usize) -> Result<(), ToolError> {
    if value.len() > limit
        || value
            .chars()
            .any(|c| c == '\r' || c == '\n' || c.is_control())
    {
        return Err(ToolError::new(
            "the message header contains unsupported characters",
        ));
    }
    Ok(())
}

async fn reply(reader: &mut BufReader<tokio::io::DuplexStream>) -> Result<Vec<String>, ToolError> {
    let mut lines = Vec::new();
    loop {
        let mut line = Vec::with_capacity(128);
        loop {
            let byte = reader
                .read_u8()
                .await
                .map_err(|_| ToolError::new("iCloud Mail connection failed"))?;
            line.push(byte);
            if line.len() > 8192 {
                return Err(ToolError::new("iCloud Mail returned an oversized response"));
            }
            if byte == b'\n' {
                break;
            }
        }
        if line.is_empty() || line.len() > 8192 {
            return Err(ToolError::new("iCloud Mail returned an invalid response"));
        }
        let text = String::from_utf8_lossy(&line).trim_end().to_owned();
        let done = text.as_bytes().get(3) != Some(&b'-');
        lines.push(text);
        if lines.len() > 100 {
            return Err(ToolError::new(
                "iCloud Mail returned too many response lines",
            ));
        }
        if done {
            return Ok(lines);
        }
    }
}

fn response_code(lines: &[String]) -> Option<u16> {
    lines.last()?.get(..3)?.parse().ok()
}

async fn command(
    reader: &mut BufReader<tokio::io::DuplexStream>,
    line: &str,
    accepted: &[u16],
) -> Result<(), ToolError> {
    reader
        .get_mut()
        .write_all(line.as_bytes())
        .await
        .map_err(|_| ToolError::new("iCloud Mail connection failed"))?;
    let answer = reply(reader).await?;
    if response_code(&answer).is_some_and(|code| accepted.contains(&code)) {
        Ok(())
    } else {
        Err(ToolError::new("iCloud Mail rejected the email operation"))
    }
}

pub async fn send(
    ctx: &AccountContext<'_>,
    email: &str,
    password: &str,
    input: &Value,
    reply_headers: Option<(&str, &str)>,
) -> Result<String, ToolError> {
    let to = address(field(input, "to")?)?;
    let subject = field(input, "subject")?;
    let body = field(input, "body")?;
    header(subject, 998)?;
    if body.len() > 16_000 {
        return Err(ToolError::new("email body must be at most 16,000 bytes"));
    }

    let mut stream = BufReader::new(
        ctx.apple_mail_stream(AppleMailEndpoint::Smtp)
            .await
            .map_err(|_| ToolError::new("iCloud Mail could not be reached"))?,
    );
    // The host already performed the SMTP greeting and STARTTLS handshake before returning this
    // stream. SMTP requires a fresh EHLO after TLS is active.
    command(&mut stream, "EHLO jian.local\r\n", &[250]).await?;
    let credentials = STANDARD.encode(format!("\0{email}\0{password}"));
    command(
        &mut stream,
        &format!("AUTH PLAIN {credentials}\r\n"),
        &[235],
    )
    .await?;
    command(&mut stream, &format!("MAIL FROM:<{email}>\r\n"), &[250]).await?;
    command(&mut stream, &format!("RCPT TO:<{to}>\r\n"), &[250, 251]).await?;
    command(&mut stream, "DATA\r\n", &[354]).await?;

    // Never replay DATA if the connection drops after submission: delivery may have succeeded.
    let mut message = format!(
        "From: {email}\r\nTo: {to}\r\nSubject: {subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n"
    );
    if let Some((message_id, references)) = reply_headers {
        header(message_id, 998)?;
        header(references, 998)?;
        if !message_id.is_empty() {
            let _ = write!(message, "In-Reply-To: {message_id}\r\n");
        }
        if !references.is_empty() {
            let _ = write!(message, "References: {references}\r\n");
        }
    }
    message.push_str("\r\n");
    let normalized = body.replace("\r\n", "\n").replace('\r', "\n");
    for line in normalized.split('\n') {
        if line.starts_with('.') {
            message.push('.');
        }
        message.push_str(line);
        message.push_str("\r\n");
    }
    if message.len() > MAX_MESSAGE_BYTES {
        return Err(ToolError::new("email exceeds the message size limit"));
    }
    stream
        .get_mut()
        .write_all(message.as_bytes())
        .await
        .map_err(|_| {
            ToolError::new("email submission status is unknown; check Sent before retrying")
        })?;
    stream.get_mut().write_all(b".\r\n").await.map_err(|_| {
        ToolError::new("email submission status is unknown; check Sent before retrying")
    })?;
    let final_reply = reply(&mut stream).await.map_err(|_| {
        ToolError::new("email submission status is unknown; check Sent before retrying")
    })?;
    if response_code(&final_reply) != Some(250) {
        return Err(ToolError::new(
            "iCloud Mail did not confirm delivery; check Sent before retrying",
        ));
    }
    Ok(json!({"sent":true,"to":to,"subject":subject}).to_string())
}

pub async fn reply_message(
    ctx: &AccountContext<'_>,
    email: &str,
    password: &str,
    input: &Value,
) -> Result<String, ToolError> {
    let reference = field(input, "ref")?;
    let body = field(input, "body")?;
    let fetched = super::imap::fetch(ctx, email, password, &json!({"ref": reference})).await?;
    let parsed: Value = serde_json::from_str(&fetched)
        .map_err(|_| ToolError::new("the referenced message could not be read"))?;
    let headers = parsed
        .get("headers")
        .ok_or_else(|| ToolError::new("the referenced message has no headers"))?;
    let from = headers
        .get("from")
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::new("the referenced message has no sender"))?;
    let to = from
        .rsplit_once('<')
        .and_then(|(_, tail)| tail.split_once('>').map(|(address, _)| address))
        .unwrap_or(from)
        .trim();
    let to = address(to)?;
    let subject = headers.get("subject").and_then(Value::as_str).unwrap_or("");
    let message_id = headers
        .get("message-id")
        .and_then(Value::as_str)
        .unwrap_or("");
    let next = json!({"to":to,"subject": if subject.to_ascii_lowercase().starts_with("re:") { subject.to_owned() } else { format!("Re: {subject}") },"body":body});
    send(ctx, email, password, &next, Some((message_id, message_id))).await
}
