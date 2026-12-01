//! The job that compacts a thread, `thread.compact`.
//!
//! The work is [`jian_runtime::Compactor`]; this is what a gateway adds: reading the thread from
//! the payload, asking a [`ModelSource`] which model the tenant summarizes with, and saying which
//! failures are worth another attempt. A job runs as its own tenant, so it reaches only that
//! tenant's threads and is counted against only that tenant's token limit.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_core::{ModelPrice, ProviderKind};
use jian_llm::{Effort, LlmError, Provider};
use jian_protocol::runs::ActivityKind;
use jian_runtime::{CompactError, Compacted, Compactor};
use jian_store::{AgentId, AgentModel, Database, StoreError, SubagentTier, TenantCtx, ThreadId};

use crate::events::EventBus;
use crate::runs::activity_of;
use crate::workspace::{announce_with, now_ms};
use crate::{JobContext, JobError, JobHandler};

/// How many of a thread's newest messages stay out of a summary.
const KEEP_RECENT: usize = 12;
/// The same when a person asked for the summary: what was said last is still in front of them.
const KEEP_ASKED: usize = 2;

/// The model a tenant's compactions go to.
pub struct Model {
    /// Its provider.
    pub provider: Arc<dyn Provider>,
    /// Which vendor it is, for the usage row.
    pub kind: ProviderKind,
    /// The provider's id of the model.
    pub model: String,
    /// How many tokens it reads at once: what a run keeps its context under.
    pub context_window: u32,
    /// The most tokens it writes in one answer.
    pub max_output: u32,
    /// How hard it is asked to think; `None` for one that takes no level.
    pub effort: Option<Effort>,
    /// Whether it answers faster, at the vendor's higher price.
    pub fast: bool,
    /// What it costs, when that is known: never of one that answers faster, whose price is another.
    pub price: Option<ModelPrice>,
    /// Whether it calls tools: one that does not refuses a request that offers any.
    pub tools: bool,
    /// Whether it reads images, as far as is known: one that does not is told of them in words.
    pub images: bool,
}

/// Where a tenant's summarizing model comes from. Agent runs use it too.
pub trait ModelSource: Send + Sync {
    /// The model for `tenant`, or `None` when it has none to use.
    fn model(&self, tenant: &TenantCtx) -> BoxFuture<'_, Option<Model>>;

    /// The model an agent that chose `chosen` answers with. A source that cannot honour the
    /// choice gives the tenant's default, as an agent that chose nothing gets.
    fn model_for(
        &self,
        tenant: &TenantCtx,
        chosen: Option<AgentModel>,
    ) -> BoxFuture<'_, Option<Model>> {
        let _ = chosen;
        self.model(tenant)
    }

    /// The model of a subagent of that agent, for work that needs `tier`: never one above the
    /// agent's own, which is what a source that knows no other gives. It never answers faster at
    /// the vendor's higher price: nobody reads it as it is written.
    fn tier_for(
        &self,
        tenant: &TenantCtx,
        chosen: Option<AgentModel>,
        tier: SubagentTier,
    ) -> BoxFuture<'_, Option<Model>> {
        let _ = tier;
        self.model_for(tenant, chosen)
    }

    /// A cheaper model of the account that agent answers through, for the small judgments beside
    /// a turn. `None` where the account has none, and the agent's own model does.
    fn light_for(
        &self,
        tenant: &TenantCtx,
        chosen: Option<AgentModel>,
    ) -> BoxFuture<'_, Option<Model>> {
        let _ = (tenant, chosen);
        Box::pin(std::future::ready(None))
    }
}

/// Compacts the threads of the jobs it is given.
pub struct ThreadCompactor {
    models: Arc<dyn ModelSource>,
    events: Arc<dyn EventBus>,
}

impl ThreadCompactor {
    /// A compactor that summarizes with the models `models` gives, and tells `events` how it goes.
    #[must_use]
    pub fn new(models: Arc<dyn ModelSource>, events: Arc<dyn EventBus>) -> Self {
        Self { models, events }
    }

    /// Tells the thread what its agent is at. A job from before the payload said whose it is
    /// tells nobody.
    async fn tell(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        agent: Option<&AgentId>,
        thread: &ThreadId,
        kind: ActivityKind,
    ) {
        if let Some(agent) = agent {
            let activity = activity_of(agent, thread, kind);
            announce_with(db, self.events.as_ref(), ctx, thread, None, activity).await;
        }
    }
}

impl JobHandler for ThreadCompactor {
    fn handle(&self, context: JobContext) -> BoxFuture<'_, Result<(), JobError>> {
        Box::pin(async move {
            let JobContext { job, tenant, db } = context;
            let thread = job.payload["threadId"]
                .as_str()
                .map(ThreadId::new)
                .ok_or_else(|| JobError::permanent("the payload has no threadId"))?;
            // The model of the agent whose conversation it is: another's may read less at once
            // than the thread holds, or cost more. A job from before the payload said so has none.
            let agent = job.payload["agentId"].as_str().map(AgentId::new);
            let chosen = match &agent {
                Some(agent) => db
                    .agent_model(&tenant, agent)
                    .await
                    .map_err(|e| JobError::retry(e.to_string()))?,
                None => None,
            };
            let Some(model) = self.models.model_for(&tenant, chosen).await else {
                self.tell(
                    &db,
                    &tenant,
                    agent.as_ref(),
                    &thread,
                    ActivityKind::NotSummarized,
                )
                .await;
                return Err(JobError::permanent("no model is set up to summarize with"));
            };
            let compactor = Compactor {
                db: &db,
                ctx: &tenant,
                provider: model.provider.as_ref(),
                kind: model.kind,
                model: &model.model,
                price: model.price.as_ref(),
                agent: agent.as_ref(),
                keep_recent: match job.payload["asked"].as_bool() {
                    Some(true) => KEEP_ASKED,
                    _ => KEEP_RECENT,
                },
            };
            let tell = |kind| self.tell(&db, &tenant, agent.as_ref(), &thread, kind);
            tell(ActivityKind::Summarizing).await;
            let done = compactor.compact(&thread, now_ms()).await;
            match &done {
                Ok(Compacted::Done { .. }) => tell(ActivityKind::Summarized).await,
                Ok(Compacted::NothingToDo) => tell(ActivityKind::NothingToSummarize).await,
                // Whoever is at it says how that ends.
                Ok(Compacted::Busy) => {}
                Err(_) => tell(ActivityKind::NotSummarized).await,
            }
            match done {
                Ok(Compacted::Done { .. } | Compacted::Busy | Compacted::NothingToDo) => Ok(()),
                // Over its limit: trying again this month changes nothing.
                Err(CompactError::Store(StoreError::QuotaExceeded(what))) => {
                    Err(JobError::permanent(format!("over the {what} limit")))
                }
                // Asking again sends the whole conversation again, for the same answer.
                Err(
                    error @ (CompactError::NoSummary | CompactError::Llm(LlmError::ContextTooLong)),
                ) => Err(JobError::permanent(error.to_string())),
                Err(error) => Err(JobError::retry(error.to_string())),
            }
        })
    }
}
