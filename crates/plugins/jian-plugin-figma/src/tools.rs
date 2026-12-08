//! Figma tools for bounded file inspection and explicitly authorized comment changes.

use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Value, json};
use url::form_urlencoded;

use crate::{api, error::FigmaError};

const MAX_NODE_IDS: usize = 10;
const MAX_COMMENT: usize = 10_000;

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

pub(crate) fn definitions() -> Vec<ToolDef> {
    vec![
        definition(
            "get_current_user",
            "Get the Figma user associated with this access token.",
            json!({"type":"object","properties":{}}),
            true,
        ),
        definition(
            "get_file_metadata",
            "Get file title, owner, last-touched information, editor type, version and sharing metadata.",
            json!({"type":"object","required":["file_key"],"properties":{"file_key":{"type":"string","maxLength":128}}}),
            true,
        ),
        definition(
            "get_file",
            "Read a Figma file's document structure. Depth 1 returns page names; depth 2 returns pages and their top-level objects.",
            json!({"type":"object","required":["file_key"],"properties":{"file_key":{"type":"string","maxLength":128},"depth":{"type":"integer","minimum":1,"maximum":4}}}),
            true,
        ),
        definition(
            "get_file_nodes",
            "Read up to 10 selected node IDs and their children, optionally limiting traversal depth.",
            json!({"type":"object","required":["file_key","node_ids"],"properties":{"file_key":{"type":"string","maxLength":128},"node_ids":{"type":"array","minItems":1,"maxItems":10,"items":{"type":"string","maxLength":64}},"depth":{"type":"integer","minimum":1,"maximum":4}}}),
            true,
        ),
        definition(
            "list_components",
            "List published components in a Figma file.",
            json!({"type":"object","required":["file_key"],"properties":{"file_key":{"type":"string","maxLength":128}}}),
            true,
        ),
        definition(
            "list_comments",
            "List comments on a Figma file as Markdown when available.",
            json!({"type":"object","required":["file_key"],"properties":{"file_key":{"type":"string","maxLength":128}}}),
            true,
        ),
        definition(
            "post_comment",
            "Post a comment on a Figma file. This changes the shared file.",
            json!({"type":"object","required":["file_key","message"],"properties":{"file_key":{"type":"string","maxLength":128},"message":{"type":"string","minLength":1,"maxLength":10000},"reply_to":{"type":"string","maxLength":128}}}),
            false,
        ),
        definition(
            "delete_comment",
            "Delete a comment authored by this connected Figma account. This cannot be undone.",
            json!({"type":"object","required":["file_key","comment_id"],"properties":{"file_key":{"type":"string","maxLength":128},"comment_id":{"type":"string","maxLength":128}}}),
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
        "get_current_user" => get(ctx, &token, "/v1/me").await?,
        "get_file_metadata" => {
            let key = identifier(input, "file_key", &is_file_key)?;
            get(ctx, &token, &format!("/v1/files/{key}/meta")).await?
        }
        "get_file" => {
            let key = identifier(input, "file_key", &is_file_key)?;
            let depth = depth(input)?;
            let query = form_urlencoded::Serializer::new(String::new())
                .append_pair("depth", &depth.to_string())
                .finish();
            get(ctx, &token, &format!("/v1/files/{key}?{query}")).await?
        }
        "get_file_nodes" => {
            let key = identifier(input, "file_key", &is_file_key)?;
            let ids = node_ids(input)?;
            let joined = ids.join(",");
            let depth = depth(input)?;
            let query = form_urlencoded::Serializer::new(String::new())
                .append_pair("ids", &joined)
                .append_pair("depth", &depth.to_string())
                .finish();
            get(ctx, &token, &format!("/v1/files/{key}/nodes?{query}")).await?
        }
        "list_components" => {
            let key = identifier(input, "file_key", &is_file_key)?;
            get(ctx, &token, &format!("/v1/files/{key}/components")).await?
        }
        "list_comments" => {
            let key = identifier(input, "file_key", &is_file_key)?;
            let query = form_urlencoded::Serializer::new(String::new())
                .append_pair("as_md", "true")
                .finish();
            get(ctx, &token, &format!("/v1/files/{key}/comments?{query}")).await?
        }
        "post_comment" => {
            let key = identifier(input, "file_key", &is_file_key)?;
            let message = input
                .get("message")
                .and_then(Value::as_str)
                .filter(|text| !text.trim().is_empty() && text.len() <= MAX_COMMENT)
                .ok_or(FigmaError::Input(
                    "message must contain 1 to 10000 characters",
                ))?;
            let mut body = json!({"message": message});
            if let Some(reply_to) = optional_identifier(input, "reply_to", &is_comment_id)? {
                body["comment_id"] = json!(reply_to);
            }
            let response = api::send(
                ctx,
                &token,
                "POST",
                &format!("/v1/files/{key}/comments"),
                Some(body),
            )
            .await?;
            api::json(&response)?
        }
        "delete_comment" => {
            let key = identifier(input, "file_key", &is_file_key)?;
            let comment = identifier(input, "comment_id", &is_comment_id)?;
            let response = api::send(
                ctx,
                &token,
                "DELETE",
                &format!("/v1/files/{key}/comments/{comment}"),
                None,
            )
            .await?;
            if !(200..300).contains(&response.status) {
                return Err(FigmaError::Status(response.status).into());
            }
            json!({"deleted": true})
        }
        _ => return Err(ToolError::new(format!("there is no Figma tool `{tool}`"))),
    };
    Ok(result)
}

async fn get(ctx: &AccountContext<'_>, token: &Secret, path: &str) -> Result<Value, FigmaError> {
    let response = api::send(ctx, token, "GET", path, None).await?;
    api::json(&response)
}

fn identifier(
    input: &Value,
    key: &'static str,
    valid: &impl Fn(&str) -> bool,
) -> Result<String, FigmaError> {
    optional_identifier(input, key, valid)?
        .ok_or(FigmaError::Input("a required identifier is missing"))
}

fn optional_identifier(
    input: &Value,
    key: &'static str,
    valid: &impl Fn(&str) -> bool,
) -> Result<Option<String>, FigmaError> {
    let Some(value) = input.get(key) else {
        return Ok(None);
    };
    let value = value
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 128 && valid(value))
        .ok_or(FigmaError::Input("an identifier has an invalid format"))?;
    Ok(Some(value.to_owned()))
}

fn is_file_key(value: &str) -> bool {
    value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}

fn is_comment_id(value: &str) -> bool {
    value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}

fn node_ids(input: &Value) -> Result<Vec<String>, FigmaError> {
    let ids = input
        .get("node_ids")
        .and_then(Value::as_array)
        .filter(|ids| !ids.is_empty() && ids.len() <= MAX_NODE_IDS)
        .ok_or(FigmaError::Input("node_ids must contain 1 to 10 node IDs"))?;
    ids.iter()
        .map(|id| {
            let id = id
                .as_str()
                .map(str::trim)
                .filter(|id| {
                    !id.is_empty()
                        && id.len() <= 64
                        && id
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b":_-".contains(&byte))
                })
                .ok_or(FigmaError::Input("a node ID has an invalid format"))?;
            Ok(id.to_owned())
        })
        .collect()
}

fn depth(input: &Value) -> Result<u64, FigmaError> {
    match input.get("depth") {
        None => Ok(2),
        Some(value) => value
            .as_u64()
            .filter(|depth| (1..=4).contains(depth))
            .ok_or(FigmaError::Input("depth must be from 1 to 4")),
    }
}
