//! The tools that link an identity and tell the creator.

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_runtime::{Family, PEOPLE, Tool, ToolEnv};
use jian_store::PersonId;
use serde_json::{Value, json};

use crate::channels::hub::{ChannelHub, creator_text};

use super::{LINK_IDENTITY, TELL_CREATOR, failed, identity_of, spec, text_of};
pub(super) struct Link {
    pub(super) channels: Option<ChannelHub>,
}

impl Tool for Link {
    fn name(&self) -> &'static str {
        "person_link_identity"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "person_link_identity",
            LINK_IDENTITY,
            &json!({
                "id": {"type": "string"},
                "channel": {"type": "string"},
                "address": {"type": "string"}
            }),
            &["id", "channel", "address"],
        )
    }

    fn family(&self) -> Family {
        PEOPLE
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
            let id = PersonId::new(text_of(input, "id")?.to_owned());
            let identity = identity_of(input, self.channels.as_ref())?;
            let asked = env
                .db
                .request_identity_link(
                    env.ctx,
                    env.agent,
                    &id,
                    &identity,
                    &format!("run:{}", env.run),
                )
                .await
                .map_err(|e| failed(&e))?
                .ok_or("you do not know that person, or you do not answer them")?;
            let request = asked.request;
            if asked.created
                && let Some(channels) = &self.channels
            {
                let text = format!(
                    "Link {} on {} to a person? Send /confirm {} or /deny {}.",
                    request.identity.address, request.identity.channel, request.code, request.code
                );
                if let Err(error) = channels.tell_creator(env.ctx, env.agent, &text).await {
                    tracing::warn!(%error, "telling the creator about an identity link failed");
                }
            }
            Ok(format!(
                "waiting for your creator to confirm (code {}); it is not linked yet",
                request.code
            ))
        })
    }
}

pub(super) struct TellCreator {
    pub(super) channels: Option<ChannelHub>,
}

impl Tool for TellCreator {
    fn name(&self) -> &'static str {
        TELL_CREATOR
    }

    fn spec(&self) -> ToolSpec {
        spec(
            TELL_CREATOR,
            "Sends a short message to your creator about the person writing now, who you do not know: say who they say they are and what they want. The creator is told where they write from; you do not need to say. Your own answer goes to this chat.",
            &json!({"text": {"type": "string"}}),
            &["text"],
        )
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
            let said: String = text_of(input, "text")?.chars().take(500).collect();
            let channels = self
                .channels
                .as_ref()
                .ok_or("no channel is connected here")?;
            // Where they write from is read from the thread, never taken from the model.
            let (provider, chat) = channels
                .chat_of(env.ctx, env.agent, env.thread)
                .await
                .map_err(|e| failed(&e))?
                .ok_or("this is not a chat")?;
            channels
                .tell_creator(env.ctx, env.agent, &creator_text(&provider, &chat, &said))
                .await
                .map_err(|_| "the creator could not be reached now".to_owned())?;
            Ok("told".to_owned())
        })
    }
}
