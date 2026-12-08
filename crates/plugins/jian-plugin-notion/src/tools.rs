//! Tool definitions and bounded transformations for Notion pages and blocks.

use std::fmt::Write as _;

use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Value, json};

use crate::{api, error::NotionError};

const MAX_TEXT: usize = 20_000;
const MAX_BLOCKS: usize = 100;

fn definition(
    name: &'static str,
    description: &'static str,
    schema: Value,
    read_only: bool,
) -> ToolDef {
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
        definition(
            "search",
            "Search pages and data sources shared with this integration. Returns at most 100 results.",
            json!({"type":"object","required":["query"],"properties":{"query":{"type":"string","maxLength":200},"page_size":{"type":"integer","minimum":1,"maximum":100}}}),
            true,
        ),
        definition(
            "get_page",
            "Read the metadata for one page by its Notion page ID.",
            json!({"type":"object","required":["page_id"],"properties":{"page_id":{"type":"string","maxLength":100}}}),
            true,
        ),
        definition(
            "list_blocks",
            "Read up to 100 child blocks of a page or block. Use has_more and next_cursor for a later bounded page.",
            json!({"type":"object","required":["block_id"],"properties":{"block_id":{"type":"string","maxLength":100},"page_size":{"type":"integer","minimum":1,"maximum":100},"start_cursor":{"type":"string","maxLength":200}}}),
            true,
        ),
        definition(
            "create_page",
            "Create a page under a parent page with up to 100 plain text, heading, or bullet blocks.",
            json!({"type":"object","required":["parent_page_id","title"],"properties":{"parent_page_id":{"type":"string","maxLength":100},"title":{"type":"string","maxLength":200},"content":{"type":"string","maxLength":20000}}}),
            false,
        ),
        definition(
            "append_blocks",
            "Append up to 100 plain text, heading, or bullet blocks to a page or block. This does not replace existing content.",
            json!({"type":"object","required":["block_id","content"],"properties":{"block_id":{"type":"string","maxLength":100},"content":{"type":"string","maxLength":20000}}}),
            false,
        ),
    ]
}

pub(crate) async fn call(
    ctx: &AccountContext<'_>,
    token: Secret,
    tool: &str,
    input: &Value,
) -> Result<Value, ToolError> {
    let result = match tool {
        "search" => {
            let query = text(input, "query", 200)?;
            let size = page_size(input)?;
            api::send(
                ctx,
                &token,
                "POST",
                "/search",
                Some(json!({"query":query,"page_size":size})),
            )
            .await?
        }
        "get_page" => {
            let id = identifier(input, "page_id")?;
            api::send(ctx, &token, "GET", &format!("/pages/{id}"), None).await?
        }
        "list_blocks" => {
            let id = identifier(input, "block_id")?;
            let mut path = format!("/blocks/{id}/children?page_size={}", page_size(input)?);
            if let Some(cursor) = input.get("start_cursor").and_then(Value::as_str) {
                if cursor.len() > 200 || cursor.chars().any(char::is_control) {
                    return Err(NotionError::Input("start_cursor is invalid").into());
                }
                path.push_str("&start_cursor=");
                path.push_str(&encode_query(cursor));
            }
            api::send(ctx, &token, "GET", &path, None).await?
        }
        "create_page" => {
            let parent = identifier(input, "parent_page_id")?;
            let title = text(input, "title", 200)?;
            let blocks =
                content_blocks(input.get("content").and_then(Value::as_str).unwrap_or(""))?;
            api::send(
                ctx,
                &token,
                "POST",
                "/pages",
                Some(json!({
                    "parent":{"type":"page_id","page_id":parent},
                    "properties":{"title":{"title":[{"text":{"content":title}}]}},
                    "children":blocks
                })),
            )
            .await?
        }
        "append_blocks" => {
            let parent = identifier(input, "block_id")?;
            let blocks = content_blocks(required_text(input, "content", MAX_TEXT)?)?;
            if blocks.is_empty() {
                return Err(NotionError::Input("content must contain at least one block").into());
            }
            api::send(
                ctx,
                &token,
                "PATCH",
                &format!("/blocks/{parent}/children"),
                Some(json!({"children":blocks})),
            )
            .await?
        }
        _ => return Err(ToolError::new(format!("there is no Notion tool `{tool}`"))),
    };
    Ok(result)
}

fn required_text<'a>(
    input: &'a Value,
    key: &'static str,
    max: usize,
) -> Result<&'a str, NotionError> {
    input
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty() && s.len() <= max)
        .ok_or(NotionError::Input(
            "a required text field is missing or too long",
        ))
}
fn text(input: &Value, key: &'static str, max: usize) -> Result<String, NotionError> {
    Ok(required_text(input, key, max)?.trim().to_owned())
}
fn identifier(input: &Value, key: &'static str) -> Result<String, NotionError> {
    let id = text(input, key, 100)?;
    if id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') && (id.len() == 32 || id.len() == 36)
    {
        Ok(id)
    } else {
        Err(NotionError::Input("a Notion ID must be a UUID"))
    }
}
fn page_size(input: &Value) -> Result<u64, NotionError> {
    match input.get("page_size") {
        None => Ok(50),
        Some(v) => v
            .as_u64()
            .filter(|n| (1..=100).contains(n))
            .ok_or(NotionError::Input("page_size must be from 1 to 100")),
    }
}
fn content_blocks(content: &str) -> Result<Vec<Value>, NotionError> {
    if content.len() > MAX_TEXT {
        return Err(NotionError::Input("content is too long"));
    }
    let mut blocks = Vec::new();
    for line in content.lines() {
        if blocks.len() >= MAX_BLOCKS {
            return Err(NotionError::Input(
                "content must contain no more than 100 lines",
            ));
        }
        let (kind, line) = if let Some(value) = line.strip_prefix("# ") {
            ("heading_1", value)
        } else if let Some(value) = line.strip_prefix("## ") {
            ("heading_2", value)
        } else if let Some(value) = line.strip_prefix("- ") {
            ("bulleted_list_item", value)
        } else {
            ("paragraph", line)
        };
        let chars = line.chars().collect::<Vec<_>>();
        let rich_text = if chars.is_empty() {
            vec![json!({"type":"text","text":{"content":""}})]
        } else {
            chars
                .chunks(2000)
                .map(|chunk| {
                    let value = chunk.iter().collect::<String>();
                    json!({"type":"text","text":{"content":value}})
                })
                .collect()
        };
        blocks.push(json!({"object":"block","type":kind,(kind):{"rich_text":rich_text}}));
    }
    Ok(blocks)
}
fn encode_query(value: &str) -> String {
    let mut result = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            result.push(char::from(byte));
        } else {
            let _ = write!(result, "%{byte:02X}");
        }
    }
    result
}
