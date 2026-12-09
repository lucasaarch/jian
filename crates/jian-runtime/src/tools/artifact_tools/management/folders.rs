//! Listing and changing folders visible to the run.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_store::ArtifactFolderId;
use serde_json::{Value, json};

use super::{ArtifactEvent, actor, announce, spec, text};
use crate::families::ARTIFACTS;
use crate::tool::{Family, Tool, ToolEnv};

pub(super) fn tools() -> Vec<Arc<dyn Tool>> {
    vec![
        Arc::new(List),
        Arc::new(Create),
        Arc::new(Rename),
        Arc::new(Delete),
    ]
}

fn folder_json(folder: &jian_store::ArtifactFolder) -> Value {
    json!({
        "id": folder.id.to_string(),
        "name": folder.name,
        "createdAt": folder.created_at,
    })
}

struct List;

impl Tool for List {
    fn name(&self) -> &'static str {
        "list_artifact_folders"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "list_artifact_folders",
            "Lists folders visible in this conversation or its project. Workspace folders and folders containing out-of-scope artifacts are omitted.",
            json!({ "type": "object", "properties": {} }),
        )
    }

    fn family(&self) -> Family {
        ARTIFACTS
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn read_only(&self) -> bool {
        true
    }

    fn call<'a>(
        &'a self,
        _: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let folders = env
                .db
                .list_artifact_folders_for(env.ctx, actor(env))
                .await
                .map_err(|error| error.to_string())?;
            Ok(json!({
                "items": folders.iter().map(folder_json).collect::<Vec<_>>(),
            })
            .to_string())
        })
    }
}

struct Create;

impl Tool for Create {
    fn name(&self) -> &'static str {
        "create_artifact_folder"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "create_artifact_folder",
            "Creates a folder scoped to this conversation and its project. Its name is at most 80 characters.",
            json!({
                "type": "object",
                "properties": { "name": { "type": "string" } },
                "required": ["name"]
            }),
        )
    }

    fn family(&self) -> Family {
        ARTIFACTS
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let folder = env
                .db
                .create_artifact_folder_for(env.ctx, actor(env), text(input, "name")?)
                .await
                .map_err(|error| error.to_string())?;
            announce(env, ArtifactEvent::FoldersChanged).await;
            Ok(format!(
                "created folder `{}` \"{}\"",
                folder.id, folder.name
            ))
        })
    }
}

struct Rename;

impl Tool for Rename {
    fn name(&self) -> &'static str {
        "rename_artifact_folder"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "rename_artifact_folder",
            "Renames a folder visible in this conversation or its project. It cannot rename a folder containing out-of-scope artifacts.",
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "name": { "type": "string" }
                },
                "required": ["id", "name"]
            }),
        )
    }

    fn family(&self) -> Family {
        ARTIFACTS
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let id = ArtifactFolderId::new(text(input, "id")?.to_owned());
            let folder = env
                .db
                .rename_artifact_folder_for(env.ctx, actor(env), &id, text(input, "name")?)
                .await
                .map_err(|error| error.to_string())?
                .ok_or_else(|| format!("no folder `{id}` in this conversation or its project"))?;
            announce(env, ArtifactEvent::FoldersChanged).await;
            Ok(format!("renamed folder `{id}` to \"{}\"", folder.name))
        })
    }
}

struct Delete;

impl Tool for Delete {
    fn name(&self) -> &'static str {
        "delete_artifact_folder"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "delete_artifact_folder",
            "Deletes a folder visible in this conversation or its project. Its artifacts stay and become unfiled. A folder with out-of-scope artifacts cannot be deleted.",
            json!({
                "type": "object",
                "properties": { "id": { "type": "string" } },
                "required": ["id"]
            }),
        )
    }

    fn family(&self) -> Family {
        ARTIFACTS
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let id = ArtifactFolderId::new(text(input, "id")?.to_owned());
            if !env
                .db
                .delete_artifact_folder_for(env.ctx, actor(env), &id)
                .await
                .map_err(|error| error.to_string())?
            {
                return Err(format!(
                    "no folder `{id}` in this conversation or its project"
                ));
            }
            announce(env, ArtifactEvent::FoldersChanged).await;
            Ok(format!("deleted folder `{id}`; its artifacts are unfiled"))
        })
    }
}
