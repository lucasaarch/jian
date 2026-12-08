//! `ClickUp`'s workspace and task tools.

use jian_plugin_api::ToolDef;
use serde_json::{Map, Value, json};

use crate::api::Api;
use crate::error::ClickUpError;

fn tool(name: &'static str, description: &str, properties: &Value, read_only: bool) -> ToolDef {
    ToolDef {
        name,
        description: description.to_owned(),
        input_schema: json!({ "type": "object", "properties": properties }),
        read_only,
        machine: false,
        keywords: &[],
    }
}

/// All tools served by this plugin.
#[must_use]
pub fn defs() -> Vec<ToolDef> {
    vec![
        tool(
            "list_workspaces",
            "Lists ClickUp Workspaces authorized for this account.",
            &json!({}),
            true,
        ),
        tool(
            "list_spaces",
            "Lists Spaces in a ClickUp Workspace (API team ID).",
            &json!({ "team_id": { "type": "string" }, "archived": { "type": "boolean" } }),
            true,
        ),
        tool(
            "list_folders",
            "Lists Folders in a Space.",
            &json!({ "space_id": { "type": "string" } }),
            true,
        ),
        tool(
            "list_lists",
            "Lists Lists in a Folder or directly in a Space. Provide exactly one of folder_id or space_id.",
            &json!({ "folder_id": { "type": "string" }, "space_id": { "type": "string" } }),
            true,
        ),
        tool(
            "list_tasks",
            "Lists tasks in a ClickUp List, up to 100 per page. Page starts at 0.",
            &json!({
                "list_id": { "type": "string" }, "page": { "type": "integer" },
                "include_closed": { "type": "boolean" }, "subtasks": { "type": "boolean" }
            }),
            true,
        ),
        tool(
            "get_task",
            "Reads a task by ClickUp task ID, including its description and status.",
            &json!({ "task_id": { "type": "string" } }),
            true,
        ),
        tool(
            "create_task",
            "Creates a task in a ClickUp List. Provide the exact list ID and a task name.",
            &json!({
                "list_id": { "type": "string" }, "name": { "type": "string" },
                "description": { "type": "string" }, "markdown_content": { "type": "string" },
                "status": { "type": "string" }, "priority": { "type": "integer" },
                "assignees": { "type": "array", "items": { "type": "integer" } },
                "due_date": { "type": "integer" }
            }),
            false,
        ),
        tool(
            "update_task",
            "Changes the supplied fields of an existing ClickUp task. Only supplied fields change.",
            &json!({
                "task_id": { "type": "string" }, "name": { "type": "string" },
                "description": { "type": "string" }, "markdown_content": { "type": "string" },
                "status": { "type": "string" }, "priority": { "type": "integer" },
                "assignees": { "type": "array", "items": { "type": "integer" } },
                "due_date": { "type": "integer" }
            }),
            false,
        ),
        tool(
            "comment_task",
            "Adds a comment to a ClickUp task.",
            &json!({ "task_id": { "type": "string" }, "comment": { "type": "string" } }),
            false,
        ),
    ]
}

/// Runs a `ClickUp` tool, or returns `None` when it is not one of these tools.
pub async fn call(api: &Api<'_>, name: &str, input: &Value) -> Option<Result<Value, ClickUpError>> {
    Some(match name {
        "list_workspaces" => api
            .request("GET", "team", None)
            .await
            .map(|v| v["teams"].clone()),
        "list_spaces" => list_spaces(api, input).await,
        "list_folders" => list_folders(api, input).await,
        "list_lists" => list_lists(api, input).await,
        "list_tasks" => list_tasks(api, input).await,
        "get_task" => get_task(api, input).await,
        "create_task" => create_task(api, input).await,
        "update_task" => update_task(api, input).await,
        "comment_task" => comment_task(api, input).await,
        _ => return None,
    })
}

fn id(input: &Value, key: &str) -> Result<String, ClickUpError> {
    let value = input[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 100)
        .ok_or_else(|| ClickUpError::Input(format!("`{key}` is required")))?;
    if !value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(ClickUpError::Input(format!(
            "`{key}` contains invalid characters"
        )));
    }
    Ok(value.to_owned())
}

fn text(input: &Value, key: &str, limit: usize) -> Result<Option<String>, ClickUpError> {
    match input.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.chars().count() <= limit => Ok(Some(value.clone())),
        Some(Value::String(_)) => Err(ClickUpError::Input(format!("`{key}` is too long"))),
        Some(_) => Err(ClickUpError::Input(format!("`{key}` must be text"))),
    }
}

async fn list_spaces(api: &Api<'_>, input: &Value) -> Result<Value, ClickUpError> {
    let team = id(input, "team_id")?;
    let archived = input["archived"].as_bool().unwrap_or(false);
    let answer = api
        .request(
            "GET",
            &format!("team/{team}/space?archived={archived}"),
            None,
        )
        .await?;
    Ok(answer["spaces"].clone())
}

async fn list_folders(api: &Api<'_>, input: &Value) -> Result<Value, ClickUpError> {
    let space = id(input, "space_id")?;
    let answer = api
        .request("GET", &format!("space/{space}/folder?archived=false"), None)
        .await?;
    Ok(answer["folders"].clone())
}

async fn list_lists(api: &Api<'_>, input: &Value) -> Result<Value, ClickUpError> {
    let folder = input.get("folder_id").and_then(Value::as_str);
    let space = input.get("space_id").and_then(Value::as_str);
    let (path, label) = match (folder, space) {
        (Some(_), None) => {
            let folder = id(input, "folder_id")?;
            (format!("folder/{folder}/list?archived=false"), "lists")
        }
        (None, Some(_)) => {
            let space = id(input, "space_id")?;
            (format!("space/{space}/list?archived=false"), "lists")
        }
        _ => {
            return Err(ClickUpError::Input(
                "provide exactly one of `folder_id` or `space_id`".into(),
            ));
        }
    };
    Ok(api.request("GET", &path, None).await?[label].clone())
}

async fn list_tasks(api: &Api<'_>, input: &Value) -> Result<Value, ClickUpError> {
    let list = id(input, "list_id")?;
    let page = input["page"].as_u64().unwrap_or(0).min(1_000_000);
    let include_closed = input["include_closed"].as_bool().unwrap_or(false);
    let subtasks = input["subtasks"].as_bool().unwrap_or(false);
    let answer = api
        .request(
            "GET",
            &format!("list/{list}/task?page={page}&include_closed={include_closed}&subtasks={subtasks}&include_markdown_description=true"),
            None,
        )
        .await?;
    Ok(answer["tasks"].clone())
}

async fn get_task(api: &Api<'_>, input: &Value) -> Result<Value, ClickUpError> {
    let task = id(input, "task_id")?;
    let answer = api
        .request(
            "GET",
            &format!("task/{task}?include_markdown_description=true"),
            None,
        )
        .await?;
    Ok(answer)
}

fn optional_body(input: &Value, keys: &[&str]) -> Result<Map<String, Value>, ClickUpError> {
    let mut body = Map::new();
    for key in keys {
        if let Some(value) = input.get(*key) {
            match *key {
                "name" | "description" | "markdown_content" | "status" => {
                    let limit = if *key == "name" { 500 } else { 100_000 };
                    let value = text(input, key, limit)?
                        .ok_or_else(|| ClickUpError::Input(format!("`{key}` cannot be null")))?;
                    body.insert((*key).to_owned(), json!(value));
                }
                "priority" => {
                    let priority =
                        value
                            .as_u64()
                            .filter(|v| (1..=4).contains(v))
                            .ok_or_else(|| {
                                ClickUpError::Input("`priority` must be between 1 and 4".into())
                            })?;
                    body.insert((*key).to_owned(), json!(priority));
                }
                "due_date" => {
                    let date = value.as_i64().filter(|v| *v >= 0).ok_or_else(|| {
                        ClickUpError::Input(
                            "`due_date` must be a Unix timestamp in milliseconds".into(),
                        )
                    })?;
                    body.insert((*key).to_owned(), json!(date));
                }
                "assignees" => {
                    let users = value
                        .as_array()
                        .filter(|users| users.len() <= 100)
                        .ok_or_else(|| {
                            ClickUpError::Input("`assignees` must be an array of user IDs".into())
                        })?;
                    if users.iter().any(|user| user.as_u64().is_none()) {
                        return Err(ClickUpError::Input(
                            "`assignees` must contain integer user IDs".into(),
                        ));
                    }
                    body.insert((*key).to_owned(), json!(users));
                }
                _ => {}
            }
        }
    }
    Ok(body)
}

async fn create_task(api: &Api<'_>, input: &Value) -> Result<Value, ClickUpError> {
    let list = id(input, "list_id")?;
    let name = text(input, "name", 500)?
        .filter(|name| !name.trim().is_empty())
        .ok_or_else(|| ClickUpError::Input("`name` is required".into()))?;
    let mut body = optional_body(
        input,
        &[
            "description",
            "markdown_content",
            "status",
            "priority",
            "assignees",
            "due_date",
        ],
    )?;
    body.insert("name".to_owned(), json!(name));
    let answer = api
        .request(
            "POST",
            &format!("list/{list}/task"),
            Some(Value::Object(body)),
        )
        .await?;
    Ok(answer)
}

async fn update_task(api: &Api<'_>, input: &Value) -> Result<Value, ClickUpError> {
    let task = id(input, "task_id")?;
    let body = optional_body(
        input,
        &[
            "name",
            "description",
            "markdown_content",
            "status",
            "priority",
            "assignees",
            "due_date",
        ],
    )?;
    if body.is_empty() {
        return Err(ClickUpError::Input(
            "provide at least one task field to update".into(),
        ));
    }
    let answer = api
        .request("PUT", &format!("task/{task}"), Some(Value::Object(body)))
        .await?;
    Ok(answer)
}

async fn comment_task(api: &Api<'_>, input: &Value) -> Result<Value, ClickUpError> {
    let task = id(input, "task_id")?;
    let comment = text(input, "comment", 100_000)?
        .filter(|comment| !comment.trim().is_empty())
        .ok_or_else(|| ClickUpError::Input("`comment` is required".into()))?;
    api.request(
        "POST",
        &format!("task/{task}/comment"),
        Some(json!({ "comment_text": comment })),
    )
    .await
}
