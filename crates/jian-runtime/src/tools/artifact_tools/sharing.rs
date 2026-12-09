//! The four tools of sharing: whether an artifact's link is open, opening and closing it, its
//! password and a new link.

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_store::{Artifact, ArtifactId, ArtifactVisibility, hash_artifact_password};
use serde_json::{Value, json};

use super::{ArtifactEvent, actor, announce, not_found, spec, text};
use crate::families::SHARING;
use crate::tool::{Family, Tool, ToolEnv};

pub(super) struct ReadSharing;

impl Tool for ReadSharing {
    fn name(&self) -> &'static str {
        "read_artifact_sharing"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "read_artifact_sharing",
            "Whether an artifact's link is open (`external`) or not (`owner`) and whether it has a password, in this conversation or its project.",
            json!({
                "type": "object",
                "properties": { "id": { "type": "string" } },
                "required": ["id"]
            }),
        )
    }

    fn family(&self) -> Family {
        SHARING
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
            let id = ArtifactId::new(text(input, "id")?.to_owned());
            let share = env
                .db
                .artifact_share(env.ctx, actor(env), &id)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| not_found(&id))?;
            Ok(json!({
                "visibility": share.visibility.as_str(),
                "hasPassword": share.has_password,
            })
            .to_string())
        })
    }
}

async fn shared(env: &ToolEnv<'_>, artifact: Artifact) {
    announce(env, ArtifactEvent::Updated(artifact)).await;
}

pub(super) struct Share;

impl Tool for Share {
    fn name(&self) -> &'static str {
        "share_artifact"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "share_artifact",
            "Opens an artifact of this conversation or its project to anyone with its link (external; server only), or closes the link again (owner), only when asked. Closing it deletes its password.",
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "visibility": { "type": "string", "enum": ["owner", "external"] }
                },
                "required": ["id", "visibility"]
            }),
        )
    }

    fn family(&self) -> Family {
        SHARING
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
            let id = ArtifactId::new(text(input, "id")?.to_owned());
            let level = ArtifactVisibility::parse(text(input, "visibility")?)
                .ok_or("`visibility` is owner or external".to_owned())?;
            let artifact = env
                .db
                .set_artifact_visibility(env.ctx, actor(env), &id, level)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| not_found(&id))?;
            let now = artifact.visibility.as_str().to_owned();
            shared(env, artifact).await;
            Ok(format!("the artifact `{id}` is now {now}"))
        })
    }
}

pub(super) struct SetPassword;

impl Tool for SetPassword {
    fn name(&self) -> &'static str {
        "set_artifact_password"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "set_artifact_password",
            "Sets (4 to 128 characters) or, without `password`, removes an external artifact's link password. Readers must unlock again.",
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "password": { "type": "string" }
                },
                "required": ["id"]
            }),
        )
    }

    fn family(&self) -> Family {
        SHARING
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
            let id = ArtifactId::new(text(input, "id")?.to_owned());
            let hash = match input.get("password").and_then(Value::as_str) {
                Some(password) => Some(
                    hash_artifact_password(password)
                        .await
                        .map_err(|e| e.to_string())?,
                ),
                None => None,
            };
            let artifact = env
                .db
                .set_artifact_password(env.ctx, actor(env), &id, hash.as_deref())
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| not_found(&id))?;
            let set = artifact.has_password;
            shared(env, artifact).await;
            Ok(format!(
                "the link of `{id}` {}",
                if set {
                    "has a password now"
                } else {
                    "has no password"
                }
            ))
        })
    }
}

pub(super) struct Rotate;

impl Tool for Rotate {
    fn name(&self) -> &'static str {
        "rotate_artifact_link"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "rotate_artifact_link",
            "Gives an artifact a new link; the old one stops working at once.",
            json!({
                "type": "object",
                "properties": { "id": { "type": "string" } },
                "required": ["id"]
            }),
        )
    }

    fn family(&self) -> Family {
        SHARING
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
            let id = ArtifactId::new(text(input, "id")?.to_owned());
            let artifact = env
                .db
                .rotate_artifact_link(env.ctx, actor(env), &id)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| not_found(&id))?;
            shared(env, artifact).await;
            Ok(format!(
                "`{id}` has a new link; the old one no longer opens it"
            ))
        })
    }
}
