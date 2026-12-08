//! Vercel tools for bounded reads and an explicit deployment cancellation action.

use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Value, json};

use crate::{api, error::VercelError};

const MAX_LIMIT: u64 = 50;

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
            "get_user",
            "Get the Vercel user associated with this access token.",
            json!({"type":"object","properties":{}}),
            true,
        ),
        definition(
            "list_teams",
            "List teams available to this token. Returns up to 50 teams.",
            json!({"type":"object","properties":{"limit":{"type":"integer","minimum":1,"maximum":50}}}),
            true,
        ),
        definition(
            "list_projects",
            "List projects for the personal account or a selected team. Returns up to 50 projects.",
            json!({"type":"object","properties":{"team_id":{"type":"string","maxLength":128},"limit":{"type":"integer","minimum":1,"maximum":50}}}),
            true,
        ),
        definition(
            "get_project",
            "Get project configuration and linked repository metadata by project ID or name.",
            json!({"type":"object","required":["project"],"properties":{"project":{"type":"string","maxLength":128},"team_id":{"type":"string","maxLength":128}}}),
            true,
        ),
        definition(
            "list_deployments",
            "List recent deployments for the personal account or a selected team, optionally filtered by project, state or target.",
            json!({"type":"object","properties":{"team_id":{"type":"string","maxLength":128},"project_id":{"type":"string","maxLength":128},"state":{"type":"string","enum":["BUILDING","ERROR","INITIALIZING","QUEUED","READY","CANCELED"]},"target":{"type":"string","enum":["production","preview"]},"limit":{"type":"integer","minimum":1,"maximum":50}}}),
            true,
        ),
        definition(
            "get_deployment",
            "Get status, URLs and build metadata for a deployment ID or hostname.",
            json!({"type":"object","required":["deployment"],"properties":{"deployment":{"type":"string","maxLength":200},"team_id":{"type":"string","maxLength":128}}}),
            true,
        ),
        definition(
            "list_domains",
            "List domains registered to the personal account or a selected team.",
            json!({"type":"object","properties":{"team_id":{"type":"string","maxLength":128},"limit":{"type":"integer","minimum":1,"maximum":50}}}),
            true,
        ),
        definition(
            "cancel_deployment",
            "Cancel a deployment that is still in progress. This cannot be undone.",
            json!({"type":"object","required":["deployment"],"properties":{"deployment":{"type":"string","maxLength":128},"team_id":{"type":"string","maxLength":128}}}),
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
        "get_user" => get(ctx, &token, "/v2/user").await?,
        "list_teams" => {
            let limit = limit(input)?;
            get(ctx, &token, &format!("/v2/teams?limit={limit}")).await?
        }
        "list_projects" => {
            let mut path = format!("/v9/projects?limit={}", limit(input)?);
            add_team(input, &mut path)?;
            get(ctx, &token, &path).await?
        }
        "get_project" => {
            let project = segment(input, "project")?;
            let mut path = format!("/v9/projects/{project}");
            add_team(input, &mut path)?;
            get(ctx, &token, &path).await?
        }
        "list_deployments" => {
            let mut path = format!("/v7/deployments?limit={}", limit(input)?);
            add_team(input, &mut path)?;
            if let Some(project_id) = optional_segment(input, "project_id")? {
                push_query(&mut path, "projectId", &project_id);
            }
            if let Some(state) = optional_enum(input, "state")? {
                push_query(&mut path, "state", &state);
            }
            if let Some(target) = optional_enum(input, "target")? {
                push_query(&mut path, "target", &target);
            }
            get(ctx, &token, &path).await?
        }
        "get_deployment" => {
            let deployment = segment(input, "deployment")?;
            let mut path = format!("/v13/deployments/{deployment}");
            add_team(input, &mut path)?;
            get(ctx, &token, &path).await?
        }
        "list_domains" => {
            let mut path = format!("/v5/domains?limit={}", limit(input)?);
            add_team(input, &mut path)?;
            get(ctx, &token, &path).await?
        }
        "cancel_deployment" => {
            let deployment = segment(input, "deployment")?;
            let mut path = format!("/v12/deployments/{deployment}/cancel");
            add_team(input, &mut path)?;
            let response = api::send(ctx, &token, "PATCH", &path).await?;
            api::json(&response)?
        }
        _ => return Err(ToolError::new(format!("there is no Vercel tool `{tool}`"))),
    };
    Ok(result)
}

async fn get(ctx: &AccountContext<'_>, token: &Secret, path: &str) -> Result<Value, VercelError> {
    let response = api::send(ctx, token, "GET", path).await?;
    api::json(&response)
}

fn limit(input: &Value) -> Result<u64, VercelError> {
    match input.get("limit") {
        None => Ok(20),
        Some(value) => value
            .as_u64()
            .filter(|limit| (1..=MAX_LIMIT).contains(limit))
            .ok_or(VercelError::Input("limit must be from 1 to 50")),
    }
}

fn segment(input: &Value, key: &'static str) -> Result<String, VercelError> {
    optional_segment(input, key)?.ok_or(VercelError::Input("a required identifier is missing"))
}

fn optional_segment(input: &Value, key: &'static str) -> Result<Option<String>, VercelError> {
    let Some(value) = input.get(key) else {
        return Ok(None);
    };
    let value = value
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 200)
        .ok_or(VercelError::Input("an identifier is invalid"))?;
    if !value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    {
        return Err(VercelError::Input("an identifier is invalid"));
    }
    Ok(Some(value.to_owned()))
}

fn optional_enum(input: &Value, key: &'static str) -> Result<Option<String>, VercelError> {
    let Some(value) = input.get(key) else {
        return Ok(None);
    };
    let value = value
        .as_str()
        .ok_or(VercelError::Input("a filter value is invalid"))?;
    let allowed: &[&str] = match key {
        "state" => &[
            "BUILDING",
            "ERROR",
            "INITIALIZING",
            "QUEUED",
            "READY",
            "CANCELED",
        ],
        "target" => &["production", "preview"],
        _ => &[],
    };
    if allowed.contains(&value) {
        Ok(Some(value.to_owned()))
    } else {
        Err(VercelError::Input("a filter value is not supported"))
    }
}

fn add_team(input: &Value, path: &mut String) -> Result<(), VercelError> {
    if let Some(team_id) = optional_segment(input, "team_id")? {
        push_query(path, "teamId", &team_id);
    }
    Ok(())
}

fn push_query(path: &mut String, key: &str, value: &str) {
    path.push(if path.contains('?') { '&' } else { '?' });
    path.push_str(key);
    path.push('=');
    path.push_str(value);
}
