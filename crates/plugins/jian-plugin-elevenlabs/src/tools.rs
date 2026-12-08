//! `ElevenLabs` tool schemas and bounded responses.

use std::fmt::Write as _;

use base64::Engine as _;
use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Value, json};

use crate::{api, error::ElevenLabsError};

const MAX_SPEECH_CHARS: usize = 2_000;
const MAX_PAGE: u64 = 100;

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
            "list_voices",
            "List the voices available to this ElevenLabs account, with optional search and pagination.",
            json!({"type":"object","properties":{"search":{"type":"string","maxLength":100},"page_size":{"type":"integer","minimum":1,"maximum":100},"next_page_token":{"type":"string","maxLength":200}}}),
            true,
        ),
        definition(
            "list_models",
            "List ElevenLabs models and their supported languages and capabilities.",
            json!({"type":"object","properties":{}}),
            true,
        ),
        definition(
            "get_subscription",
            "Read the account tier, character usage, limits and reset information.",
            json!({"type":"object","properties":{}}),
            true,
        ),
        definition(
            "list_history",
            "List recent generated audio history items, up to 100 per page.",
            json!({"type":"object","properties":{"page_size":{"type":"integer","minimum":1,"maximum":100},"start_after_history_item_id":{"type":"string","maxLength":100},"voice_id":{"type":"string","maxLength":100},"source":{"type":"string","enum":["TTS","STS","Flows"]}}}),
            true,
        ),
        definition(
            "generate_speech",
            "Generate an MP3 from up to 2,000 characters of text. Returns base64 audio data for saving with a file tool.",
            json!({"type":"object","required":["voice_id","text"],"properties":{"voice_id":{"type":"string","minLength":1,"maxLength":100},"text":{"type":"string","minLength":1,"maxLength":2000},"model_id":{"type":"string","maxLength":100}}}),
            false,
        ),
    ]
}

pub(crate) async fn call(
    ctx: &AccountContext<'_>,
    key: &Secret,
    tool: &str,
    input: &Value,
) -> Result<Value, ToolError> {
    let result = match tool {
        "list_voices" => {
            let page_size = bounded_page(input, "page_size", 30)?;
            let mut path = format!("/v2/voices?page_size={page_size}");
            if let Some(search) = optional_text(input, "search", 100)? {
                path.push_str("&search=");
                path.push_str(&encode_query(&search));
            }
            if let Some(next) = optional_text(input, "next_page_token", 200)? {
                path.push_str("&next_page_token=");
                path.push_str(&encode_query(&next));
            }
            api::json(ctx, key, "GET", &path, None).await?
        }
        "list_models" => api::json(ctx, key, "GET", "/v1/models", None).await?,
        "get_subscription" => api::json(ctx, key, "GET", "/v1/user/subscription", None).await?,
        "list_history" => {
            let size = bounded_page(input, "page_size", 30)?;
            let mut path = format!("/v1/history?page_size={size}");
            for key_name in ["start_after_history_item_id", "voice_id", "source"] {
                if let Some(value) = optional_text(input, key_name, 100)? {
                    path.push('&');
                    path.push_str(key_name);
                    path.push('=');
                    path.push_str(&encode_query(&value));
                }
            }
            api::json(ctx, key, "GET", &path, None).await?
        }
        "generate_speech" => {
            let voice_id = required_text(input, "voice_id", 100)?;
            let text = required_text(input, "text", MAX_SPEECH_CHARS)?;
            let model = optional_text(input, "model_id", 100)?
                .unwrap_or_else(|| "eleven_multilingual_v2".to_owned());
            if !valid_id(&voice_id) || !valid_id(&model) {
                return Err(ElevenLabsError::Input(
                    "voice_id or model_id contains unsupported characters",
                )
                .into());
            }
            let response = api::audio(ctx, key, &voice_id, &text, &model).await?;
            json!({
                "content_type": response.headers.iter().find(|(name, _)| name == "content-type").map_or("audio/mpeg", |(_, value)| value.as_str()),
                "encoding": "base64",
                "audio": base64::engine::general_purpose::STANDARD.encode(response.body),
            })
        }
        _ => {
            return Err(ToolError::new(format!(
                "there is no ElevenLabs tool `{tool}`"
            )));
        }
    };
    Ok(result)
}

fn required_text(input: &Value, key: &'static str, max: usize) -> Result<String, ElevenLabsError> {
    input
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| {
            !value.is_empty() && value.len() <= max && !value.chars().any(char::is_control)
        })
        .map(str::to_owned)
        .ok_or(ElevenLabsError::Input(
            "a required text value is missing, invalid, or too long",
        ))
}

fn optional_text(
    input: &Value,
    key: &'static str,
    max: usize,
) -> Result<Option<String>, ElevenLabsError> {
    match input.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.trim().is_empty() => Ok(None),
        Some(Value::String(value))
            if value.len() <= max && !value.chars().any(char::is_control) =>
        {
            Ok(Some(value.trim().to_owned()))
        }
        _ => Err(ElevenLabsError::Input(
            "a text filter is invalid or too long",
        )),
    }
}

fn bounded_page(input: &Value, key: &'static str, default: u64) -> Result<u64, ElevenLabsError> {
    match input.get(key) {
        None => Ok(default),
        Some(value) => value
            .as_u64()
            .filter(|value| (1..=MAX_PAGE).contains(value))
            .ok_or(ElevenLabsError::Input("page_size must be from 1 to 100")),
    }
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}

fn encode_query(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}
