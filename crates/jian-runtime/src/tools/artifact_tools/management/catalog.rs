//! Listing the artifacts and versions visible to a run.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_core::ArtifactKind;
use jian_llm::ToolSpec;
use jian_store::{ArtifactAuthor, ArtifactFilter, ArtifactFolderId};
use serde_json::{Value, json};

use super::{actor, spec, text};
use crate::families::ARTIFACTS;
use crate::tool::{Family, Tool, ToolEnv};

pub(super) fn tools() -> Vec<Arc<dyn Tool>> {
    vec![Arc::new(List), Arc::new(ListVersions)]
}

struct List;

impl Tool for List {
    fn name(&self) -> &'static str {
        "list_artifacts"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "list_artifacts",
            "Lists artifacts in this conversation or its project, newest first. Use the returned id with `read_artifact` to inspect one. `cursor` continues a previous page.",
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Words in the title." },
                    "kind": {
                        "type": "string",
                        "enum": ArtifactKind::ALL.map(ArtifactKind::as_str)
                    },
                    "pinned": { "type": "boolean" },
                    "folderId": { "type": "string" },
                    "unfiled": { "type": "boolean" },
                    "cursor": { "type": "string", "description": "The previous page's nextCursor." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                }
            }),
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
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let kind = input
                .get("kind")
                .and_then(Value::as_str)
                .map(|kind| {
                    ArtifactKind::parse(kind)
                        .ok_or("`kind` must be a supported artifact kind".to_owned())
                })
                .transpose()?;
            let folder = input
                .get("folderId")
                .map(|value| {
                    value
                        .as_str()
                        .map(|id| ArtifactFolderId::new(id.to_owned()))
                        .ok_or("`folderId` must be a string".to_owned())
                })
                .transpose()?;
            let unfiled = input
                .get("unfiled")
                .map(|value| {
                    value
                        .as_bool()
                        .ok_or("`unfiled` must be true or false".to_owned())
                })
                .transpose()?
                .unwrap_or(false);
            let pinned = input
                .get("pinned")
                .map(|value| {
                    value
                        .as_bool()
                        .ok_or("`pinned` must be true or false".to_owned())
                })
                .transpose()?;
            let query = input
                .get("query")
                .map(|value| {
                    value
                        .as_str()
                        .map(str::to_owned)
                        .ok_or("`query` must be a string".to_owned())
                })
                .transpose()?;
            if folder.is_some() && unfiled {
                return Err("`folderId` and `unfiled` cannot be used together".to_owned());
            }
            let before = input
                .get("cursor")
                .and_then(Value::as_str)
                .map(|cursor| {
                    cursor
                        .parse::<i64>()
                        .ok()
                        .filter(|cursor| *cursor > 0)
                        .ok_or("`cursor` must be a positive page cursor".to_owned())
                })
                .transpose()?;
            let limit = input
                .get("limit")
                .and_then(Value::as_u64)
                .map(|limit| {
                    u32::try_from(limit)
                        .ok()
                        .filter(|limit| (1..=50).contains(limit))
                        .ok_or("`limit` must be from 1 to 50".to_owned())
                })
                .transpose()?
                .unwrap_or(50);
            let filter = ArtifactFilter {
                folder,
                unfiled,
                pinned,
                kind,
                query,
                ..ArtifactFilter::default()
            };
            let page = env
                .db
                .list_artifacts(env.ctx, actor(env), &filter, before, limit)
                .await
                .map_err(|error| error.to_string())?;
            let items = page
                .items
                .iter()
                .map(|artifact| {
                    json!({
                        "id": artifact.id.to_string(),
                        "kind": artifact.kind.as_str(),
                        "title": artifact.title,
                        "folderId": artifact.folder.as_ref().map(ToString::to_string),
                        "pinned": artifact.pinned,
                        "version": artifact.version,
                        "updatedAt": artifact.updated_at,
                    })
                })
                .collect::<Vec<_>>();
            Ok(json!({
                "items": items,
                "nextCursor": page.next.map(|cursor| cursor.to_string()),
            })
            .to_string())
        })
    }
}

struct ListVersions;

impl Tool for ListVersions {
    fn name(&self) -> &'static str {
        "list_artifact_versions"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "list_artifact_versions",
            "Lists the versions of an artifact in this conversation or its project, oldest first. Use `read_artifact` with a version number to read one.",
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

    fn read_only(&self) -> bool {
        true
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let id = jian_store::ArtifactId::new(text(input, "id")?.to_owned());
            let versions = env
                .db
                .artifact_versions(env.ctx, actor(env), &id)
                .await
                .map_err(|error| error.to_string())?
                .ok_or_else(|| format!("no artifact `{id}` in this conversation or its project"))?;
            let versions = versions
                .iter()
                .map(|version| {
                    let author = match &version.author {
                        ArtifactAuthor::Agent(id) => {
                            json!({ "kind": "agent", "id": id.to_string() })
                        }
                        ArtifactAuthor::Owner => json!({ "kind": "owner" }),
                    };
                    json!({
                        "version": version.version,
                        "author": author,
                        "characters": version.chars,
                        "createdAt": version.created_at,
                    })
                })
                .collect::<Vec<_>>();
            Ok(json!({ "artifactId": id.to_string(), "versions": versions }).to_string())
        })
    }
}
