//! Tool definitions and operations for Higgsfield's documented SOUL workflow and request API.

use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Value, json};

use crate::{api, error::HiggsfieldError};

const MAX_PROMPT: usize = 10_000;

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
            "generate_image",
            "Generate an image with Higgsfield SOUL standard text-to-image. This may consume the connected account's prepaid balance.",
            json!({"type":"object","required":["prompt"],"properties":{"prompt":{"type":"string","minLength":1,"maxLength":10000}}}),
            false,
        ),
        definition(
            "get_request_status",
            "Get the status and output URLs for a Higgsfield generation request by request ID.",
            json!({"type":"object","required":["request_id"],"properties":{"request_id":{"type":"string","minLength":36,"maxLength":36}}}),
            true,
        ),
        definition(
            "cancel_request",
            "Cancel a Higgsfield generation request that is still queued.",
            json!({"type":"object","required":["request_id"],"properties":{"request_id":{"type":"string","minLength":36,"maxLength":36}}}),
            false,
        ),
    ]
}

pub(crate) async fn call(
    ctx: &AccountContext<'_>,
    key_id: &str,
    key_secret: &Secret,
    tool: &str,
    input: &Value,
) -> Result<Value, ToolError> {
    match tool {
        "generate_image" => {
            let prompt = input
                .get("prompt")
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty() && value.len() <= MAX_PROMPT)
                .ok_or_else(|| {
                    HiggsfieldError::Input("provide an image prompt up to 10,000 bytes")
                })?;
            let idem = idempotency_key()?;
            let response = api::send(
                ctx,
                key_id,
                key_secret.expose(),
                "POST",
                "/higgsfield-ai/soul/v2/standard",
                Some(json!({"prompt":prompt})),
                Some(&idem),
            )
            .await?;
            api::json(response).map_err(Into::into)
        }
        "get_request_status" => {
            let id = request_id(input)?;
            let response = api::send(
                ctx,
                key_id,
                key_secret.expose(),
                "GET",
                &format!("/requests/{id}/status"),
                None,
                None,
            )
            .await?;
            api::json(response).map_err(Into::into)
        }
        "cancel_request" => {
            let id = request_id(input)?;
            let response = api::send(
                ctx,
                key_id,
                key_secret.expose(),
                "POST",
                &format!("/requests/{id}/cancel"),
                None,
                None,
            )
            .await?;
            api::json(response).map_err(Into::into)
        }
        _ => Err(ToolError::new("unknown Higgsfield tool")),
    }
}

fn request_id(input: &Value) -> Result<&str, ToolError> {
    let id = input
        .get("request_id")
        .and_then(Value::as_str)
        .ok_or_else(|| HiggsfieldError::Input("request_id must be a UUID"))?;
    let valid = id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        });
    if valid {
        Ok(id)
    } else {
        Err(HiggsfieldError::Input("request_id must be a UUID").into())
    }
}

fn idempotency_key() -> Result<String, ToolError> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| ToolError::new("could not create a request ID"))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = bytes.map(|byte| format!("{byte:02x}")).concat();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    ))
}
