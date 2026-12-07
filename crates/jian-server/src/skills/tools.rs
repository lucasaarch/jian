//! Skill management is offered only in a conversation with the owner.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_runtime::{Tool, ToolEnv};
use jian_skills::Catalog;
use jian_store::{AgentId, StoreError};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Library, LibraryError};
use crate::events::bus::EventBus;

const NAME: &str = "workspace_skills";

/// The workspace library, including skills switched off or unavailable to the current run.
pub(crate) fn workspace_skills(catalog: Arc<Catalog>, events: Arc<dyn EventBus>) -> Arc<dyn Tool> {
    Arc::new(WorkspaceSkills { catalog, events })
}

struct WorkspaceSkills {
    catalog: Arc<Catalog>,
    events: Arc<dyn EventBus>,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum Action {
    List,
    Read {
        name: String,
    },
    Create {
        markdown: String,
    },
    Edit {
        name: String,
        markdown: String,
        expected_version: i64,
    },
    Delete {
        name: String,
    },
    SetAvailable {
        name: String,
        available: bool,
    },
}

impl Action {
    async fn apply(&self, library: &Library<'_>, agent: &AgentId) -> Result<Value, LibraryError> {
        Ok(match self {
            Self::List => json!(library.list().await?),
            Self::Read { name } => json!(library.get(name).await?),
            Self::Create { markdown } => json!(library.create(markdown, Some(agent)).await?),
            Self::Edit {
                name,
                markdown,
                expected_version,
            } => {
                json!(
                    library
                        .edit(name, markdown, Some(*expected_version))
                        .await?
                )
            }
            Self::Delete { name } => json!(library.delete(name).await?),
            Self::SetAvailable { name, available } => {
                json!(library.switch(name, *available).await?)
            }
        })
    }
}

fn message(error: &LibraryError) -> String {
    match error {
        LibraryError::Store(StoreError::VersionConflict { current }) => {
            format!("the stored version is {current}: read it again before editing")
        }
        LibraryError::Store(
            StoreError::Conflict(why) | StoreError::Denied(why) | StoreError::InvalidWorkspace(why),
        ) => (*why).to_owned(),
        LibraryError::Store(error) => {
            tracing::error!(%error, "workspace skill tool failed");
            "the workspace skill library could not be reached".to_owned()
        }
        other => other.to_string(),
    }
}

impl Tool for WorkspaceSkills {
    fn name(&self) -> &'static str {
        NAME
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: NAME.to_owned(),
            description: "Manage the workspace's written and imported skills, including disabled ones. \
                          Changes apply to the shared library. Built-in and plugin skills are read-only. \
                          List to see names, metadata and availability. Read by name for current text and version. \
                          Create or edit with the complete SKILL.md: a frontmatter delimited by --- lines, \
                          with name and description, optional license and requires-tools, then instructions. \
                          Edit requires the version returned by read and keeps a version history. \
                          Delete by name removes the skill and its history. Set availability by name for the whole workspace."
                .to_owned(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "read", "create", "edit", "delete", "set_available"] },
                    "name": { "type": "string", "description": "Skill name for read, edit, delete and set_available." },
                    "markdown": { "type": "string", "description": "Full SKILL.md for create and edit." },
                    "expectedVersion": { "type": "integer", "minimum": 1, "description": "Current version, required for edit." },
                    "available": { "type": "boolean", "description": "Required for set_available." }
                },
                "required": ["action"]
            }),
            cache: false,
        }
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
            // Participants may have changed since the run's tools were selected.
            if !matches!(
                env.db
                    .alone_with_owner(env.ctx, env.thread, env.agent)
                    .await,
                Ok(true)
            ) {
                return Err(
                    "workspace skills can be managed in a private conversation with the owner"
                        .to_owned(),
                );
            }
            let action: Action = Action::deserialize(input).map_err(|e| e.to_string())?;
            let library = Library {
                db: env.db,
                ctx: env.ctx,
                catalog: &self.catalog,
                events: self.events.as_ref(),
            };
            action
                .apply(&library, env.agent)
                .await
                .map(|result| result.to_string())
                .map_err(|e| message(&e))
        })
    }
}
