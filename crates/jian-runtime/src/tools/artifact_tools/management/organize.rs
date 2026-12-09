//! Renaming, moving, pinning, duplicating and deleting artifacts.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_store::{ArtifactFolderId, ArtifactId};
use serde_json::{Value, json};

use super::{ArtifactEvent, actor, announce, not_found, spec, text};
use crate::families::ARTIFACTS;
use crate::tool::{Family, Tool, ToolEnv};

pub(super) fn tools() -> Vec<Arc<dyn Tool>> {
    vec![
        Arc::new(Rename),
        Arc::new(Move),
        Arc::new(Pin),
        Arc::new(Duplicate),
        Arc::new(Delete),
    ]
}

fn artifact_id(input: &Value) -> Result<ArtifactId, String> {
    text(input, "id").map(|id| ArtifactId::new(id.to_owned()))
}

struct Rename;

impl Tool for Rename {
    fn name(&self) -> &'static str {
        "rename_artifact"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "rename_artifact",
            "Renames an artifact in this conversation or its project without changing its source.",
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "title": { "type": "string", "description": "At most 120 characters." }
                },
                "required": ["id", "title"]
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
            let id = artifact_id(input)?;
            let artifact = env
                .db
                .rename_artifact_for(env.ctx, actor(env), &id, text(input, "title")?)
                .await
                .map_err(|error| error.to_string())?
                .ok_or_else(|| not_found(&id))?;
            announce(env, ArtifactEvent::Updated(artifact.clone())).await;
            Ok(format!("renamed artifact `{id}` to \"{}\"", artifact.title))
        })
    }
}

struct Move;

impl Tool for Move {
    fn name(&self) -> &'static str {
        "move_artifact"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "move_artifact",
            "Moves an artifact in this conversation or its project into one of its folders. Set `folderId` to null to remove it from a folder.",
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "folderId": { "type": ["string", "null"] }
                },
                "required": ["id", "folderId"]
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
            let id = artifact_id(input)?;
            let Some(folder) = input.get("folderId") else {
                return Err("`folderId` is required; use null for no folder".to_owned());
            };
            let folder = match folder {
                Value::Null => None,
                Value::String(id) => Some(ArtifactFolderId::new(id.clone())),
                _ => return Err("`folderId` must be a string or null".to_owned()),
            };
            let artifact = env
                .db
                .move_artifact_for(env.ctx, actor(env), &id, folder.as_ref())
                .await
                .map_err(|error| error.to_string())?
                .ok_or_else(|| not_found(&id))?;
            announce(env, ArtifactEvent::Updated(artifact.clone())).await;
            Ok(match artifact.folder {
                Some(folder) => format!("moved artifact `{id}` into folder `{folder}`"),
                None => format!("moved artifact `{id}` out of its folder"),
            })
        })
    }
}

struct Pin;

impl Tool for Pin {
    fn name(&self) -> &'static str {
        "pin_artifact"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "pin_artifact",
            "Pins or unpins an artifact in this conversation or its project so it is easier to find.",
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "pinned": { "type": "boolean" }
                },
                "required": ["id", "pinned"]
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
            let id = artifact_id(input)?;
            let pinned = input
                .get("pinned")
                .and_then(Value::as_bool)
                .ok_or("`pinned` is required and must be true or false".to_owned())?;
            let artifact = env
                .db
                .pin_artifact_for(env.ctx, actor(env), &id, pinned)
                .await
                .map_err(|error| error.to_string())?
                .ok_or_else(|| not_found(&id))?;
            announce(env, ArtifactEvent::Updated(artifact)).await;
            Ok(format!(
                "artifact `{id}` {}",
                if pinned { "is pinned" } else { "is unpinned" }
            ))
        })
    }
}

struct Duplicate;

impl Tool for Duplicate {
    fn name(&self) -> &'static str {
        "duplicate_artifact"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "duplicate_artifact",
            "Makes a private copy of the latest version of an artifact in this conversation or its project. The copy starts unpinned and outside any folder.",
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
            let id = artifact_id(input)?;
            let (artifact, version) = env
                .db
                .duplicate_artifact_for(env.ctx, actor(env), &id)
                .await
                .map_err(|error| error.to_string())?
                .ok_or_else(|| not_found(&id))?;
            announce(env, ArtifactEvent::Created(artifact.clone())).await;
            Ok(format!(
                "copied `{id}` as artifact `{}` \"{}\" (version {})",
                artifact.id, artifact.title, version.version
            ))
        })
    }
}

struct Delete;

impl Tool for Delete {
    fn name(&self) -> &'static str {
        "delete_artifact"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "delete_artifact",
            "Permanently deletes an artifact in this conversation or its project and every version. This cannot be undone.",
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
            let id = artifact_id(input)?;
            if !env
                .db
                .delete_artifact_for(env.ctx, actor(env), &id)
                .await
                .map_err(|error| error.to_string())?
            {
                return Err(not_found(&id));
            }
            announce(env, ArtifactEvent::Deleted(id.clone())).await;
            Ok(format!("deleted artifact `{id}` and all its versions"))
        })
    }
}
