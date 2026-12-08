//! Fixed Railway operations with bounded arguments and result sets.

use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Value, json};

use crate::{api, error::RailwayError};

const MAX_ID: usize = 128;
const MAX_LOGS: u64 = 100;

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
            "list_projects",
            "List projects visible to this Railway token. A project token returns its scoped project if Railway permits this query.",
            json!({"type":"object","properties":{}}),
            true,
        ),
        definition(
            "get_project",
            "Read a project by ID, including its services and environments.",
            json!({"type":"object","required":["project_id"],"properties":{"project_id":{"type":"string","minLength":1,"maxLength":128}}}),
            true,
        ),
        definition(
            "list_deployments",
            "List up to 20 recent deployments for one project and service.",
            json!({"type":"object","required":["project_id","service_id"],"properties":{"project_id":{"type":"string","minLength":1,"maxLength":128},"service_id":{"type":"string","minLength":1,"maxLength":128},"limit":{"type":"integer","minimum":1,"maximum":20}}}),
            true,
        ),
        definition(
            "deployment_logs",
            "Read up to 100 log entries for a deployment.",
            json!({"type":"object","required":["deployment_id"],"properties":{"deployment_id":{"type":"string","minLength":1,"maxLength":128},"limit":{"type":"integer","minimum":1,"maximum":100}}}),
            true,
        ),
        definition(
            "deploy_service",
            "Start a deployment for a Railway service in a specific environment. This changes the remote service state.",
            json!({"type":"object","required":["service_id","environment_id"],"properties":{"service_id":{"type":"string","minLength":1,"maxLength":128},"environment_id":{"type":"string","minLength":1,"maxLength":128}}}),
            false,
        ),
    ]
}

pub(crate) async fn call(
    ctx: &AccountContext<'_>,
    token: &Secret,
    tool: &str,
    input: &Value,
) -> Result<Value, ToolError> {
    let (query, variables) = match tool {
        "list_projects" => (
            "query { projects { edges { node { id name description createdAt updatedAt } } } }",
            json!({}),
        ),
        "get_project" => {
            let id = identifier(input, "project_id")?;
            (
                "query project($id: String!) { project(id: $id) { id name description createdAt updatedAt services { edges { node { id name icon } } } environments { edges { node { id name } } } } }",
                json!({"id":id}),
            )
        }
        "list_deployments" => {
            let project_id = identifier(input, "project_id")?;
            let service_id = identifier(input, "service_id")?;
            let limit = bounded(input, "limit", 5, 20)?;
            (
                "query deployments($input: DeploymentListInput!, $first: Int!) { deployments(input: $input, first: $first) { edges { node { id status createdAt } } } }",
                json!({"input":{"projectId":project_id,"serviceId":service_id},"first":limit}),
            )
        }
        "deployment_logs" => {
            let id = identifier(input, "deployment_id")?;
            let limit = bounded(input, "limit", MAX_LOGS, MAX_LOGS)?;
            (
                "query deploymentLogs($deploymentId: String!, $limit: Int) { deploymentLogs(deploymentId: $deploymentId, limit: $limit) { timestamp message severity } }",
                json!({"deploymentId":id,"limit":limit}),
            )
        }
        "deploy_service" => {
            let service_id = identifier(input, "service_id")?;
            let environment_id = identifier(input, "environment_id")?;
            (
                "mutation serviceInstanceDeploy($serviceId: String!, $environmentId: String!) { serviceInstanceDeploy(serviceId: $serviceId, environmentId: $environmentId) }",
                json!({"serviceId":service_id,"environmentId":environment_id}),
            )
        }
        _ => return Err(ToolError::new(format!("there is no Railway tool `{tool}`"))),
    };
    let mut answer = api::request(ctx, token, query, variables)
        .await
        .map_err(ToolError::from)?;
    // The projects query has no documented paging argument; cap what reaches the model.
    if tool == "list_projects"
        && let Some(edges) = answer
            .pointer_mut("/projects/edges")
            .and_then(Value::as_array_mut)
    {
        edges.truncate(50);
    }
    Ok(answer)
}

fn identifier(input: &Value, key: &'static str) -> Result<String, RailwayError> {
    input
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| {
            !value.is_empty() && value.len() <= MAX_ID && !value.chars().any(char::is_control)
        })
        .map(str::to_owned)
        .ok_or(RailwayError::Input(
            "a required Railway ID is missing or invalid",
        ))
}

fn bounded(input: &Value, key: &'static str, default: u64, max: u64) -> Result<u64, RailwayError> {
    match input.get(key) {
        None => Ok(default),
        Some(value) => value
            .as_u64()
            .filter(|n| (1..=max).contains(n))
            .ok_or(RailwayError::Input(
                "the requested result limit is out of range",
            )),
    }
}
