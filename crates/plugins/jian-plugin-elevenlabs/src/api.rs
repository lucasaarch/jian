//! Bounded `ElevenLabs` HTTP operations. API keys and response bodies never enter errors or logs.

use jian_plugin_api::{AccountContext, HttpRequest, HttpResponse, Secret};
use serde_json::Value;

use crate::error::ElevenLabsError;

const API: &str = "https://api.elevenlabs.io";
const MAX_RESPONSE: usize = 1024 * 1024;

pub(crate) async fn verify(ctx: &AccountContext<'_>, key: &Secret) -> Result<(), ElevenLabsError> {
    let response = request(ctx, key, "GET", "/v1/user", None, "application/json").await?;
    if response.status == 200 {
        Ok(())
    } else {
        Err(ElevenLabsError::Status(response.status))
    }
}

pub(crate) async fn json(
    ctx: &AccountContext<'_>,
    key: &Secret,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, ElevenLabsError> {
    let response = request(
        ctx,
        key,
        method,
        path,
        body.map(|value| value.to_string().into_bytes()),
        "application/json",
    )
    .await?;
    if !(200..300).contains(&response.status) {
        return Err(ElevenLabsError::Status(response.status));
    }
    serde_json::from_slice(&response.body).map_err(|_| ElevenLabsError::Response)
}

pub(crate) async fn audio(
    ctx: &AccountContext<'_>,
    key: &Secret,
    voice_id: &str,
    text: &str,
    model_id: &str,
) -> Result<HttpResponse, ElevenLabsError> {
    let path = format!("/v1/text-to-speech/{voice_id}?output_format=mp3_22050_32");
    let body = serde_json::json!({"text": text, "model_id": model_id})
        .to_string()
        .into_bytes();
    let response = request(ctx, key, "POST", &path, Some(body), "audio/mpeg").await?;
    if !(200..300).contains(&response.status) {
        return Err(ElevenLabsError::Status(response.status));
    }
    Ok(response)
}

async fn request(
    ctx: &AccountContext<'_>,
    key: &Secret,
    method: &str,
    path: &str,
    body: Option<Vec<u8>>,
    accept: &str,
) -> Result<HttpResponse, ElevenLabsError> {
    if !path.starts_with("/v1/") && !path.starts_with("/v2/") {
        return Err(ElevenLabsError::Input("the API path is invalid"));
    }
    let response = ctx
        .http(HttpRequest {
            method: method.to_owned(),
            url: format!("{API}{path}"),
            headers: vec![
                ("xi-api-key".to_owned(), key.expose().to_owned()),
                ("accept".to_owned(), accept.to_owned()),
                ("content-type".to_owned(), "application/json".to_owned()),
            ],
            body,
        })
        .await
        .map_err(|_| ElevenLabsError::Unavailable)?;
    if response.body.len() > MAX_RESPONSE {
        return Err(ElevenLabsError::Response);
    }
    Ok(response)
}
