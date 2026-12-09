//! Who hears a run, and how it ended.

//!
//! A run that ends `done` in the thread of a chat channel sends what it said to that chat
//! ([`crate::ChannelHub::deliver_answer`]), once: the run is terminal after it.

use futures_util::future::BoxFuture;
use jian_protocol::artifacts::ArtifactWriting;
use jian_protocol::client::{DeltaPayload, Topic};
use jian_protocol::runs::{ActivityKind, AgentActivity, RunDelta};
use jian_runtime::{Activity, ArtifactEvent, RunEvent, RunEvents};
use jian_store::{Database, Run, TenantCtx};

use crate::agents::objectives::objective_view;
use crate::agents::subagents::subagent_view;
use crate::artifacts::events::{
    announce_created_with, announce_gone_with, announce_updated_with, announce_version,
};
use crate::events::announce::announce_with;
use crate::events::bus::EventBus;
use crate::runs::run_view;
use crate::threads::views::message_view;

pub(super) enum Finish {
    Done,
    /// Done, with a question to the person: nothing goes on by itself before they answer.
    Asked,
    /// Parked on a call: the run is `waiting` already and holds nothing.
    Waiting,
    Failed(String),
    Stopped,
}

/// Tells the people who see the thread what the run does.
pub(super) struct Listener<'a> {
    pub(super) db: &'a Database,
    pub(super) ctx: &'a TenantCtx,
    pub(super) events: &'a dyn EventBus,
    pub(super) run: &'a Run,
}

impl Listener<'_> {
    pub(super) async fn state(&self) {
        match self.db.run_by_id(self.ctx, &self.run.id).await {
            Ok(Some(run)) => self.send(DeltaPayload::RunUpdated(run_view(&run))).await,
            Ok(None) => {}
            Err(error) => tracing::warn!(%error, "could not read a run to announce it"),
        }
    }

    pub(super) async fn send(&self, payload: DeltaPayload) {
        announce_with(self.events, self.ctx, payload).await;
    }
}

impl Listener<'_> {
    /// What an artifact tool did: the writing goes to the home's threads topic, what was saved to
    /// its artifacts topic.
    pub(super) async fn artifact(&self, event: ArtifactEvent) {
        match event {
            ArtifactEvent::Writing {
                call_id,
                kind,
                title,
                chars,
            } => {
                let writing = ArtifactWriting {
                    run_id: self.run.id.clone(),
                    thread_id: self.run.thread.to_string(),
                    call_id,
                    kind,
                    title,
                    chars: u32::try_from(chars).unwrap_or(u32::MAX),
                };
                self.send(DeltaPayload::ArtifactWriting(writing)).await;
            }
            ArtifactEvent::Created(artifact) => {
                announce_created_with(self.events, self.ctx, &artifact).await;
            }
            ArtifactEvent::Version { artifact, version } => {
                announce_version(self.events, self.ctx, &artifact, &version).await;
            }
            ArtifactEvent::Updated(artifact) => {
                announce_updated_with(self.events, self.ctx, &artifact).await;
            }
            ArtifactEvent::Deleted(id) => {
                announce_gone_with(self.events, self.ctx, &id).await;
            }
            ArtifactEvent::FoldersChanged => {
                self.events
                    .publish(
                        self.ctx.id(),
                        Topic::Artifacts,
                        DeltaPayload::ArtifactFoldersUpdated,
                    )
                    .await;
            }
        }
    }
}

impl RunEvents for Listener<'_> {
    fn emit(&self, event: RunEvent) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            match event {
                RunEvent::Text(text) => {
                    let delta = RunDelta {
                        run_id: self.run.id.clone(),
                        thread_id: self.run.thread.to_string(),
                        text,
                        restarted: false,
                    };
                    self.send(DeltaPayload::RunDelta(delta)).await;
                }
                RunEvent::Restarted => {
                    let delta = RunDelta {
                        run_id: self.run.id.clone(),
                        thread_id: self.run.thread.to_string(),
                        text: String::new(),
                        restarted: true,
                    };
                    self.send(DeltaPayload::RunDelta(delta)).await;
                }
                RunEvent::Message(message) => {
                    self.send(DeltaPayload::MessageCreated(message_view(&message)))
                        .await;
                }
                RunEvent::State(_) => self.state().await,
                RunEvent::Objective(objective) => {
                    let view = objective_view(&objective);
                    self.send(DeltaPayload::ObjectiveUpdated(view)).await;
                }
                RunEvent::Subagent(sub) => {
                    self.send(DeltaPayload::SubagentUpdated(subagent_view(&sub)))
                        .await;
                }
                RunEvent::Artifact(event) => self.artifact(event).await,
                RunEvent::Activity(activity) => {
                    let (kind, text) = match activity {
                        Activity::Doing(text) => (ActivityKind::Doing, Some(text)),
                        Activity::Summarizing => (ActivityKind::Summarizing, None),
                        Activity::Summarized => (ActivityKind::Summarized, None),
                        Activity::NotSummarized => (ActivityKind::NotSummarized, None),
                        Activity::Retrying => (ActivityKind::Retrying, None),
                        Activity::Answering => (ActivityKind::Answering, None),
                        Activity::StandardSpeed => (ActivityKind::StandardSpeed, None),
                    };
                    let activity = AgentActivity {
                        agent_id: self.run.agent.to_string(),
                        thread_id: self.run.thread.to_string(),
                        kind,
                        text,
                    };
                    self.send(DeltaPayload::AgentActivity(activity)).await;
                }
            }
        })
    }
}
