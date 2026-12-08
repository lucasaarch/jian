//! `HeyGen` tools for resource discovery and explicitly requested video generation.

use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Map, Value, json};

use crate::{api, error::HeyGenError};

const MAX_PROMPT: usize = 20_000;
const MAX_SCRIPT: usize = 20_000;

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
            "list_avatars",
            "List avatar groups available in the connected HeyGen account.",
            json!({"type":"object","properties":{}}),
            true,
        ),
        definition(
            "list_avatar_looks",
            "List avatar looks available in the connected HeyGen account. Use a returned look ID for avatar video generation.",
            json!({"type":"object","properties":{}}),
            true,
        ),
        definition(
            "list_voices",
            "List voices available in the connected HeyGen account.",
            json!({"type":"object","properties":{}}),
            true,
        ),
        definition(
            "list_videos",
            "List videos in the connected HeyGen account.",
            json!({"type":"object","properties":{}}),
            true,
        ),
        definition(
            "get_video",
            "Get the status, result URL and metadata for a HeyGen video.",
            json!({"type":"object","required":["video_id"],"properties":{"video_id":{"type":"string","minLength":1,"maxLength":128}}}),
            true,
        ),
        definition(
            "create_video_agent",
            "Generate a prompt-driven video with HeyGen Video Agent. This consumes account credits.",
            json!({"type":"object","required":["prompt"],"properties":{"prompt":{"type":"string","minLength":1,"maxLength":20000},"avatar_id":{"type":"string","maxLength":128},"voice_id":{"type":"string","maxLength":128},"style_id":{"type":"string","maxLength":128},"orientation":{"type":"string","enum":["landscape","portrait"]},"incognito_mode":{"type":"boolean"}}}),
            false,
        ),
        definition(
            "create_avatar_video",
            "Generate an avatar video from a script and selected avatar look and voice. This consumes account credits.",
            json!({"type":"object","required":["avatar_id","voice_id","script"],"properties":{"avatar_id":{"type":"string","minLength":1,"maxLength":128},"voice_id":{"type":"string","minLength":1,"maxLength":128},"script":{"type":"string","minLength":1,"maxLength":20000},"title":{"type":"string","maxLength":200},"resolution":{"type":"string","enum":["720p","1080p"]},"aspect_ratio":{"type":"string","enum":["16:9","9:16"]}}}),
            false,
        ),
        definition(
            "delete_video",
            "Permanently delete a HeyGen video. This cannot be undone.",
            json!({"type":"object","required":["video_id"],"properties":{"video_id":{"type":"string","minLength":1,"maxLength":128}}}),
            false,
        ),
    ]
}

pub(crate) async fn call(
    ctx: &AccountContext<'_>,
    key: Secret,
    tool: &str,
    input: &Value,
) -> Result<Value, ToolError> {
    let (method, path, body) = match tool {
        "list_avatars" => ("GET", "/v3/avatars".to_owned(), None),
        "list_avatar_looks" => ("GET", "/v3/avatars/looks".to_owned(), None),
        "list_voices" => ("GET", "/v3/voices".to_owned(), None),
        "list_videos" => ("GET", "/v3/videos".to_owned(), None),
        "get_video" => (
            "GET",
            format!("/v3/videos/{}", id(input, "video_id")?),
            None,
        ),
        "create_video_agent" => {
            let mut payload = Map::new();
            payload.insert(
                "prompt".to_owned(),
                Value::String(text(input, "prompt", MAX_PROMPT)?),
            );
            for field in ["avatar_id", "voice_id", "style_id"] {
                if let Some(value) = optional_id(input, field)? {
                    payload.insert(field.to_owned(), Value::String(value));
                }
            }
            if let Some(orientation) =
                optional_enum(input, "orientation", &["landscape", "portrait"])?
            {
                payload.insert("orientation".to_owned(), Value::String(orientation));
            }
            if let Some(value) = input.get("incognito_mode") {
                let Some(value) = value.as_bool() else {
                    return Err(HeyGenError::Input("incognito_mode must be a boolean").into());
                };
                payload.insert("incognito_mode".to_owned(), Value::Bool(value));
            }
            (
                "POST",
                "/v3/video-agents".to_owned(),
                Some(Value::Object(payload)),
            )
        }
        "create_avatar_video" => {
            let mut payload = Map::new();
            payload.insert(
                "avatar_id".to_owned(),
                Value::String(id(input, "avatar_id")?),
            );
            payload.insert("voice_id".to_owned(), Value::String(id(input, "voice_id")?));
            payload.insert(
                "script".to_owned(),
                Value::String(text(input, "script", MAX_SCRIPT)?),
            );
            if let Some(title) = optional_text(input, "title", 200)? {
                payload.insert("title".to_owned(), Value::String(title));
            }
            if let Some(resolution) = optional_enum(input, "resolution", &["720p", "1080p"])? {
                payload.insert("resolution".to_owned(), Value::String(resolution));
            }
            if let Some(ratio) = optional_enum(input, "aspect_ratio", &["16:9", "9:16"])? {
                payload.insert("aspect_ratio".to_owned(), Value::String(ratio));
            }
            (
                "POST",
                "/v3/videos".to_owned(),
                Some(Value::Object(payload)),
            )
        }
        "delete_video" => (
            "DELETE",
            format!("/v3/videos/{}", id(input, "video_id")?),
            None,
        ),
        _ => return Err(ToolError::new(format!("there is no HeyGen tool `{tool}`"))),
    };

    let response = api::send(ctx, &key, method, &path, body).await?;
    api::json(&response).map_err(Into::into)
}

fn id(input: &Value, key: &'static str) -> Result<String, HeyGenError> {
    optional_id(input, key)?.ok_or(HeyGenError::Input("a required identifier is missing"))
}

fn optional_id(input: &Value, key: &'static str) -> Result<Option<String>, HeyGenError> {
    let Some(value) = input.get(key) else {
        return Ok(None);
    };
    let value = value
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 128)
        .ok_or(HeyGenError::Input("an identifier is invalid"))?;
    if !value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(HeyGenError::Input("an identifier is invalid"));
    }
    Ok(Some(value.to_owned()))
}

fn text(input: &Value, key: &'static str, max: usize) -> Result<String, HeyGenError> {
    optional_text(input, key, max)?.ok_or(HeyGenError::Input("a required text value is missing"))
}

fn optional_text(
    input: &Value,
    key: &'static str,
    max: usize,
) -> Result<Option<String>, HeyGenError> {
    let Some(value) = input.get(key) else {
        return Ok(None);
    };
    let value = value
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= max)
        .ok_or(HeyGenError::Input("a text value is empty or too long"))?;
    Ok(Some(value.to_owned()))
}

fn optional_enum(
    input: &Value,
    key: &'static str,
    allowed: &[&str],
) -> Result<Option<String>, HeyGenError> {
    let Some(value) = input.get(key) else {
        return Ok(None);
    };
    let value = value
        .as_str()
        .ok_or(HeyGenError::Input("an option is invalid"))?;
    if allowed.contains(&value) {
        Ok(Some(value.to_owned()))
    } else {
        Err(HeyGenError::Input("an option is not supported"))
    }
}
