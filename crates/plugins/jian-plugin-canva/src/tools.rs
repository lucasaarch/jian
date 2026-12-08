//! Bounded Canva design and export operations.

use jian_plugin_api::ToolDef;
use serde_json::{Value, json};
use url::form_urlencoded::byte_serialize;

use crate::api::Api;
use crate::error::CanvaError;

fn tool(name: &'static str, description: &str, properties: &Value, read_only: bool) -> ToolDef {
    ToolDef {
        name,
        description: description.to_owned(),
        input_schema: json!({"type":"object","properties":properties}),
        read_only,
        machine: false,
        keywords: &[],
    }
}

/// The tools this plugin provides.
#[must_use]
pub fn defs() -> Vec<ToolDef> {
    vec![
        tool(
            "list_designs",
            "Searches designs the connected Canva user can access.",
            &json!({
                "query":{"type":"string"}, "ownership":{"type":"string","enum":["any", "owned", "shared"]},
                "sort_by":{"type":"string","enum":["relevance","modified_descending","modified_ascending","title_descending","title_ascending"]},
                "limit":{"type":"integer","minimum":1,"maximum":100}, "continuation":{"type":"string"}
            }),
            true,
        ),
        tool(
            "get_design",
            "Reads Canva metadata for one exact design ID.",
            &json!({"design_id":{"type":"string"}}),
            true,
        ),
        tool(
            "create_export",
            "Starts an asynchronous export for a design in the chosen format.",
            &json!({
                "design_id":{"type":"string"}, "format":{"type":"string","enum":["pdf","png","jpg","gif","pptx"]},
                "pages":{"type":"array","items":{"type":"integer"}},
                "export_quality":{"type":"string","enum":["regular","pro"]},
                "jpeg_quality":{"type":"integer","minimum":1,"maximum":100}
            }),
            false,
        ),
        tool(
            "get_export",
            "Checks an export job and returns download links when ready.",
            &json!({"job_id":{"type":"string"}}),
            true,
        ),
    ]
}

/// Runs a tool, or returns `None` when its name is not handled here.
pub async fn call(api: &Api<'_>, name: &str, input: &Value) -> Option<Result<Value, CanvaError>> {
    Some(match name {
        "list_designs" => list_designs(api, input).await,
        "get_design" => get_design(api, input).await,
        "create_export" => create_export(api, input).await,
        "get_export" => get_export(api, input).await,
        _ => return None,
    })
}

fn id(input: &Value, key: &str) -> Result<String, CanvaError> {
    let value = input
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty() && value.len() <= 200)
        .ok_or_else(|| CanvaError::Input(format!("`{key}` is required")))?;
    if !value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(CanvaError::Input(format!(
            "`{key}` contains invalid characters"
        )));
    }
    Ok(value.to_owned())
}

async fn list_designs(api: &Api<'_>, input: &Value) -> Result<Value, CanvaError> {
    let limit = input
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(25)
        .clamp(1, 100);
    let mut pairs = vec![("limit", limit.to_string())];
    for key in ["query", "ownership", "sort_by", "continuation"] {
        if let Some(value) = input
            .get(key)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
        {
            let max = if key == "query" { 255 } else { 500 };
            if value.len() > max {
                return Err(CanvaError::Input(format!("`{key}` is too long")));
            }
            let accepted = match key {
                "ownership" => matches!(value, "any" | "owned" | "shared"),
                "sort_by" => matches!(
                    value,
                    "relevance"
                        | "modified_descending"
                        | "modified_ascending"
                        | "title_descending"
                        | "title_ascending"
                ),
                _ => true,
            };
            if !accepted {
                return Err(CanvaError::Input(format!(
                    "`{key}` has an unsupported value"
                )));
            }
            pairs.push((key, value.to_owned()));
        }
    }
    let query = pairs
        .iter()
        .map(|(key, value)| {
            format!(
                "{}={}",
                byte_serialize(key.as_bytes()).collect::<String>(),
                byte_serialize(value.as_bytes()).collect::<String>()
            )
        })
        .collect::<Vec<_>>()
        .join("&");
    api.request("GET", &format!("designs?{query}"), None).await
}

async fn get_design(api: &Api<'_>, input: &Value) -> Result<Value, CanvaError> {
    let design = id(input, "design_id")?;
    api.request("GET", &format!("designs/{design}"), None).await
}

async fn create_export(api: &Api<'_>, input: &Value) -> Result<Value, CanvaError> {
    let design_id = id(input, "design_id")?;
    let format = input
        .get("format")
        .and_then(Value::as_str)
        .ok_or_else(|| CanvaError::Input("`format` is required".to_owned()))?;
    if !matches!(format, "pdf" | "png" | "jpg" | "gif" | "pptx") {
        return Err(CanvaError::Input(
            "`format` must be pdf, png, jpg, gif, or pptx".to_owned(),
        ));
    }
    let mut format_body = json!({"type": format});
    if let Some(export_quality) = input.get("export_quality").and_then(Value::as_str) {
        if !matches!(export_quality, "regular" | "pro") {
            return Err(CanvaError::Input(
                "`export_quality` must be regular or pro".to_owned(),
            ));
        }
        format_body["export_quality"] = json!(export_quality);
    }
    if format == "jpg" {
        let quality = input
            .get("jpeg_quality")
            .and_then(Value::as_u64)
            .ok_or_else(|| {
                CanvaError::Input(
                    "`jpeg_quality` is required for JPG exports and must be from 1 to 100"
                        .to_owned(),
                )
            })?;
        if !(1..=100).contains(&quality) {
            return Err(CanvaError::Input(
                "`jpeg_quality` must be from 1 to 100".to_owned(),
            ));
        }
        format_body["quality"] = json!(quality);
    }
    if let Some(pages) = input.get("pages") {
        let values = pages
            .as_array()
            .filter(|pages| pages.len() <= 200)
            .ok_or_else(|| {
                CanvaError::Input("`pages` must be an array of at most 200 page numbers".to_owned())
            })?;
        if values
            .iter()
            .any(|page| page.as_u64().is_none_or(|page| page == 0))
        {
            return Err(CanvaError::Input(
                "page numbers must be positive integers".to_owned(),
            ));
        }
        format_body["pages"] = json!(values);
    }
    api.request(
        "POST",
        "exports",
        Some(json!({"design_id": design_id, "format": format_body})),
    )
    .await
}

async fn get_export(api: &Api<'_>, input: &Value) -> Result<Value, CanvaError> {
    let job = id(input, "job_id")?;
    api.request("GET", &format!("exports/{job}"), None).await
}
