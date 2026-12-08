//! The bounded tool catalog and output adapter for a hosted Composio session.

use std::collections::HashSet;

use jian_plugin_api::{Secret, ToolDef};
use jian_plugin_mcp::names;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::api::Host;
use crate::error::Error;
use crate::mcp::Session;
use crate::schema;

const MAX_PAGES: usize = 8;
const MAX_TOOLS: usize = 128;
const MAX_SCANNED: usize = 512;
const MAX_CATALOG_BYTES: usize = 256 * 1024;
const MAX_DESCRIPTION_BYTES: usize = 2048;
const MAX_ARGUMENT_BYTES: usize = 64 * 1024;
const MAX_RESULT_BYTES: usize = 32 * 1024;
const RESULT_TRUNCATION_NOTICE: &str = "\n[Composio result truncated]";

pub(crate) struct Entry {
    pub(crate) def: ToolDef,
    pub(crate) original: String,
}

pub(crate) async fn list(
    host: Host<'_>,
    key: &Secret,
    session: &Session,
) -> Result<Vec<Entry>, Error> {
    let mut tools = Vec::new();
    let mut exposed = HashSet::new();
    let mut seen_cursors = HashSet::new();
    let mut params = json!({});
    let mut scanned = 0;
    let mut used = 0;
    'pages: for _ in 0..MAX_PAGES {
        let result = match session.request(host, key, "tools/list", &params).await {
            Ok(result) => result,
            Err(Error::ResponseSize) if !tools.is_empty() => break,
            Err(error) => return Err(error),
        };
        let page = result
            .get("tools")
            .and_then(Value::as_array)
            .ok_or(Error::Protocol)?;
        for item in page {
            scanned += 1;
            if scanned > MAX_SCANNED || tools.len() >= MAX_TOOLS {
                break 'pages;
            }
            if let Some((entry, size)) = definition(item, session, key)
                && used + size <= MAX_CATALOG_BYTES
                && exposed.insert(entry.def.name)
            {
                tools.push(entry);
                used += size;
            }
        }
        let Some(next) = result
            .get("nextCursor")
            .and_then(Value::as_str)
            .filter(|next| !next.is_empty() && next.len() <= 1024)
        else {
            break;
        };
        if !seen_cursors.insert(next.to_owned()) {
            break;
        }
        params = json!({ "cursor": next });
    }
    if tools.is_empty() {
        return Err(Error::NoTools);
    }
    Ok(tools)
}

fn definition(item: &Value, session: &Session, key: &Secret) -> Option<(Entry, usize)> {
    let original = item.get("name")?.as_str()?;
    if original.is_empty()
        || original.len() > 128
        || !original
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        || contains_secret(&item.to_string(), session, key)
    {
        return None;
    }
    let (input_schema, size) = schema::adapt(item.get("inputSchema")?)?;
    let description = item
        .get("description")
        .and_then(Value::as_str)
        .filter(|description| !description.trim().is_empty())
        .unwrap_or(original);
    let description = description
        [..description.floor_char_boundary(MAX_DESCRIPTION_BYTES.min(description.len()))]
        .to_owned();
    let size = size + description.len() + original.len();
    let name = names::interned(&local_name(original))?;
    let def = ToolDef {
        name,
        description,
        input_schema,
        read_only: item
            .pointer("/annotations/readOnlyHint")
            .and_then(Value::as_bool)
            == Some(true)
            && item
                .pointer("/annotations/destructiveHint")
                .and_then(Value::as_bool)
                != Some(true),
        machine: false,
        keywords: &[],
    };
    Some((
        Entry {
            def,
            original: original.to_owned(),
        },
        size,
    ))
}

fn local_name(original: &str) -> String {
    let lowercase = original.to_ascii_lowercase();
    if original
        .bytes()
        .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
        && original.len() <= 32
    {
        return lowercase;
    }
    // Composio's own slugs are uppercase. Keep other servers' case-sensitive names distinct
    // from those slugs and from one another when adapting them to Jian's lowercase names.
    let clean = names::exposed(&lowercase);
    let digest = format!("{:x}", Sha256::digest(original.as_bytes()));
    format!("{}_{:.16}", &clean[..clean.len().min(15)], digest)
}

pub(crate) async fn call(
    host: Host<'_>,
    key: &Secret,
    session: &Session,
    tool: &str,
    arguments: &Value,
) -> Result<String, Error> {
    if !arguments.is_object() || arguments.to_string().len() > MAX_ARGUMENT_BYTES {
        return Err(Error::Arguments);
    }
    let result = session
        .request(
            host,
            key,
            "tools/call",
            &json!({ "name": tool, "arguments": arguments }),
        )
        .await?;
    if !result.is_object() {
        return Err(Error::Protocol);
    }
    match result.get("isError") {
        Some(Value::Bool(true)) => return Err(Error::Execution),
        None | Some(Value::Bool(false)) => {}
        Some(_) => return Err(Error::Protocol),
    }
    Ok(render(&result, session, key))
}

fn contains_secret(text: &str, session: &Session, key: &Secret) -> bool {
    session
        .sensitive_values(key)
        .any(|secret| text.contains(secret) || text.contains(json_string_contents(secret).as_str()))
}

fn json_string_contents(text: &str) -> String {
    let encoded = Value::String(text.to_owned()).to_string();
    encoded[1..encoded.len() - 1].to_owned()
}

fn render(result: &Value, session: &Session, key: &Secret) -> String {
    let mut output =
        if let Some(structured) = result.get("structuredContent").filter(|v| !v.is_null()) {
            structured.to_string()
        } else if let Some(content) = result.get("content").and_then(Value::as_array) {
            content
                .iter()
                .filter(|part| part.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            String::new()
        };
    if contains_secret(&output, session, key) {
        return "Composio returned a result that contained session credentials. Jian withheld it."
            .to_owned();
    }
    if output.is_empty() {
        return "Composio returned no text or structured result.".to_owned();
    }
    if output.len() > MAX_RESULT_BYTES {
        output.truncate(
            output.floor_char_boundary(MAX_RESULT_BYTES - RESULT_TRUNCATION_NOTICE.len()),
        );
        output.push_str(RESULT_TRUNCATION_NOTICE);
    }
    output
}
