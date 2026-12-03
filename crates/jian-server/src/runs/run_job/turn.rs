//! A run's job from claim to end: taking the lease, driving the loop, resuming a parked run.

//!
//! A run that ends `done` in the thread of a chat channel sends what it said to that chat
//! ([`crate::ChannelHub::deliver_answer`]), once: the run is terminal after it.

use jian_core::ThreadKind;
use jian_protocol::client::DeltaPayload;
use jian_protocol::runs::{RunLeft, RunLeftKind};
use jian_runtime::{ASK, queue_compaction_if_due, system_now_ms};
use jian_store::{
    Database, NewEvent, ObjectiveState, RUN_FAILED_EVENT, Run, RunLease, RunOrigin, RunState,
    StoreError, SubagentTier, TenantCtx,
};

use serde_json::json;

use crate::agents::subagents::report_back;
use crate::events::announce::announce_with;
use crate::runs::auto_continue::{after_run, still_wanted};
use crate::runs::working::{Ended, Left};
use crate::{JobContext, JobError};

/// How long a run holds its place under the tenant's concurrency limit. Long, because it is
/// given back when the run ends, and only a crash leaves it to expire.
use super::{AgentRunner, Finish, LEASE_MS, LEASE_WAIT, Listener, model_ref};
pub(super) async fn end(
    db: &Database,
    ctx: &TenantCtx,
    run: &Run,
    state: RunState,
    why: Option<&str>,
) {
    if let Err(error) = db.set_run_state(ctx, &run.id, state, why).await {
        tracing::warn!(%error, "could not record how a run ended");
    }
}

impl AgentRunner {
    pub(super) async fn handle_run(&self, context: JobContext) -> Result<(), JobError> {
        let JobContext { job, tenant, db } = context;
        let id = job.payload["runId"]
            .as_str()
            .ok_or_else(|| JobError::permanent("the payload has no runId"))?;
        let store = |e: StoreError| JobError::retry(e.to_string());
        let Some(run) = db.run_by_id(&tenant, id).await.map_err(store)? else {
            return Err(JobError::permanent("no such run"));
        };
        if run.state.is_terminal() {
            // A subagent that was stopped before a worker took it has no one to report it.
            report_back(&db, self.events.as_ref(), &tenant, &run).await;
            return Ok(());
        }
        if let Some(call_id) = job.payload["callId"].as_str() {
            return self.go_on(&db, &tenant, &run, call_id).await;
        }
        let listener = Listener {
            db: &db,
            ctx: &tenant,
            events: self.events.as_ref(),
            run: &run,
        };
        if run.origin == RunOrigin::Continue
            && !still_wanted(&db, &tenant, &run).await.map_err(store)?
        {
            // The objective was dropped, blocked or met while the run waited in the queue.
            end(&db, &tenant, &run, RunState::Stopped, None).await;
            listener.state().await;
            return Ok(());
        }
        if !db.claim_run(&tenant, id).await.map_err(store)? {
            // Queued no more and not finished: a worker died with it in hand.
            end(&db, &tenant, &run, RunState::Failed, Some("interrupted")).await;
            listener.state().await;
            report_back(&db, self.events.as_ref(), &tenant, &run).await;
            return Ok(());
        }
        let lease = match lease(&db, &tenant).await {
            Ok(lease) => lease,
            Err(error) => {
                // Over the concurrency limit: back to the queue to wait for a place.
                end(&db, &tenant, &run, RunState::Queued, None).await;
                return Err(error);
            }
        };
        self.drive(&db, &tenant, &run, &lease).await;
        Ok(())
    }

    /// The job after a call's answer (a subagent's report): takes the run back from `waiting`
    /// and goes on from that call.
    pub(super) async fn go_on(
        &self,
        db: &Database,
        tenant: &TenantCtx,
        run: &Run,
        call_id: &str,
    ) -> Result<(), JobError> {
        let store = |e: StoreError| JobError::retry(e.to_string());
        if run.state != RunState::Waiting {
            return Ok(());
        }
        if !db
            .subagent_ended(tenant, &run.id, call_id)
            .await
            .map_err(store)?
        {
            return Ok(());
        }
        self.resume(db, tenant, &run.id, call_id).await
    }

    /// Takes the parked run back and drives it from `call_id`.
    pub(super) async fn resume(
        &self,
        db: &Database,
        tenant: &TenantCtx,
        run: &str,
        call_id: &str,
    ) -> Result<(), JobError> {
        let store = |e: StoreError| JobError::retry(e.to_string());
        // The place first: a run that cannot be given one stays parked, and this job tries again.
        let lease = lease(db, tenant).await?;
        if !db.resume_run(tenant, run, call_id).await.map_err(store)? {
            if let Err(error) = db.release_run_lease(tenant, &lease).await {
                tracing::warn!(%error, "could not give a run lease back");
            }
            return Ok(());
        }
        let Some(run) = db.run_by_id(tenant, run).await.map_err(store)? else {
            return Ok(());
        };
        self.drive(db, tenant, &run, &lease).await;
        Ok(())
    }

    /// Runs a run this worker holds (`running`, with a lease) until it ends or parks.
    pub(super) async fn drive(
        &self,
        db: &Database,
        tenant: &TenantCtx,
        run: &Run,
        lease: &RunLease,
    ) {
        let _at_work = self.working.begin(tenant.id(), &run.agent);
        let listener = Listener {
            db,
            ctx: tenant,
            events: self.events.as_ref(),
            run,
        };
        listener.state().await;
        let chosen = db
            .agent_model(tenant, &run.agent)
            .await
            .unwrap_or_else(|error| {
                tracing::warn!(%error, "could not read an agent's model; using the default");
                None
            });
        let model = match subagent_tier(db, tenant, run).await {
            Some(tier) => self.models.tier_for(tenant, chosen, tier).await,
            None => self.models.model_for(tenant, chosen).await,
        };
        let finish = match &model {
            Some(model) => Box::pin(self.run(db, tenant, run, model)).await,
            None => Finish::Failed("no model is set up to answer with".to_owned()),
        };
        if let Err(error) = db.release_run_lease(tenant, lease).await {
            tracing::warn!(%error, "could not give a run lease back");
        }
        match &finish {
            Finish::Done | Finish::Asked => end(db, tenant, run, RunState::Done, None).await,
            Finish::Waiting => {}
            Finish::Failed(why) => end(db, tenant, run, RunState::Failed, Some(why)).await,
            Finish::Stopped => end(db, tenant, run, RunState::Stopped, None).await,
        }
        listener.state().await;
        if !matches!(finish, Finish::Waiting) {
            report_back(db, self.events.as_ref(), tenant, run).await;
        }
        if matches!(finish, Finish::Done | Finish::Asked) {
            if let Some(channels) = &self.channels {
                channels.deliver_answer(tenant, run).await;
            }
            if matches!(finish, Finish::Done) {
                after_run(db, self.events.as_ref(), tenant, run).await;
            }
            // Nobody waits for it: it reads the conversation as the next turn would.
            if let Some(model) = &model {
                let point = model_ref(model).point();
                let queued = queue_compaction_if_due(db, tenant, &run.thread, &run.agent, point);
                if let Err(error) = queued.await {
                    tracing::warn!(%error, "could not check whether the thread needs a summary");
                }
            }
        }
        if let Err(error) = self.tell_the_host(db, tenant, run, &finish).await {
            tracing::warn!(%error, "could not tell the host what a run left");
        }
        if let Finish::Failed(why) = &finish {
            tell_the_agent_it_failed(db, tenant, run, why).await;
        }
        if run.origin == RunOrigin::Schedule {
            let error = match &finish {
                Finish::Done | Finish::Asked => Some(None),
                Finish::Failed(why) => Some(Some(why.as_str())),
                Finish::Stopped => Some(Some("the run was stopped")),
                Finish::Waiting => None,
            };
            if let Some(error) = error {
                say_on_schedule(db, tenant, run, error).await;
            }
        }
    }
}

impl AgentRunner {
    /// Says what a run that ended left for the person. Nothing of one that goes on by itself, that
    /// works for another, that said nothing, or that is of a chat somewhere else.
    pub(super) async fn tell_the_host(
        &self,
        db: &Database,
        tenant: &TenantCtx,
        run: &Run,
        finish: &Finish,
    ) -> Result<(), StoreError> {
        if matches!(run.origin, RunOrigin::Subagent | RunOrigin::Stranger)
            || !matches!(
                db.thread_kind(tenant, &run.thread).await?,
                Some(ThreadKind::Dm | ThreadKind::Group)
            )
        {
            return Ok(());
        }
        let (thread, agent) = (&run.thread, &run.agent);
        let left = match finish {
            Finish::Asked => db
                .run_call(tenant, thread, agent, &run.id, ASK)
                .await?
                .and_then(|input| {
                    let input: serde_json::Value = serde_json::from_str(&input).ok()?;
                    let asked = input["questions"][0]["question"].as_str()?;
                    Some(Left::Asked(asked.to_owned()))
                }),
            // The objective is still open: another run is on its way.
            Finish::Done
                if db
                    .objective(tenant, thread, agent)
                    .await?
                    .is_some_and(|objective| objective.state == ObjectiveState::Open) =>
            {
                None
            }
            Finish::Done => db
                .run_answer(tenant, thread, agent, &run.id)
                .await?
                .map(Left::Said),
            // Nobody asked for it, and the agent is told.
            Finish::Failed(_) if run.origin == RunOrigin::Wake => None,
            Finish::Failed(why) => Some(Left::Failed(why.clone())),
            Finish::Waiting | Finish::Stopped => None,
        };
        let Some(left) = left else { return Ok(()) };
        let Some(known) = db.agent(tenant, agent).await? else {
            return Ok(());
        };
        // The host decides nothing: it cannot see a run's origin or its objective, so what it
        // tells is what the server sends here.
        let (kind, text) = match &left {
            Left::Said(text) => (RunLeftKind::Said, text),
            Left::Asked(text) => (RunLeftKind::Asked, text),
            Left::Failed(text) => (RunLeftKind::Failed, text),
        };
        let payload = DeltaPayload::RunLeft(RunLeft {
            run_id: run.id.clone(),
            agent_id: agent.to_string(),
            name: known.name.clone(),
            thread_id: thread.to_string(),
            kind,
            text: text.clone(),
        });
        announce_with(self.events.as_ref(), tenant, payload).await;
        if self.working.heard() {
            self.working.ended(Ended {
                agent: agent.to_string(),
                name: known.name,
                thread: thread.to_string(),
                left,
            });
        }
        Ok(())
    }
}

/// How much model a subagent's run was said to need; `None` for any other run. One that cannot be
/// read is the middle one, which is never above what the agent itself answers with.
pub(super) async fn subagent_tier(
    db: &Database,
    tenant: &TenantCtx,
    run: &Run,
) -> Option<SubagentTier> {
    if run.origin != RunOrigin::Subagent {
        return None;
    }
    match db.subagent_of_run(tenant, &run.id).await {
        Ok(sub) => sub.map(|sub| sub.tier),
        Err(error) => {
            tracing::warn!(%error, "could not read a subagent's tier");
            Some(SubagentTier::Standard)
        }
    }
}

/// A scheduled run's end goes to the schedule's `last_error` (cleared when it went well).
pub(super) async fn say_on_schedule(
    db: &Database,
    tenant: &TenantCtx,
    run: &Run,
    error: Option<&str>,
) {
    let result = match db.run_schedule(tenant, &run.id).await {
        Ok(Some(schedule)) => db.set_schedule_error(tenant, &schedule, error).await,
        Ok(None) => Ok(()),
        Err(error) => Err(error),
    };
    if let Err(error) = result {
        tracing::warn!(%error, "could not record a scheduled run's end on its schedule");
    }
}

/// A run that failed is an event in its own agent's box, so its next wake may try again or
/// say what went wrong. A wake's own failed run is not: that would be a loop the budget alone
/// ends.
pub(super) async fn tell_the_agent_it_failed(
    db: &Database,
    tenant: &TenantCtx,
    run: &Run,
    why: &str,
) {
    if run.origin == RunOrigin::Wake {
        return;
    }
    let event = NewEvent {
        kind: RUN_FAILED_EVENT.to_owned(),
        thread: Some(run.thread.clone()),
        payload: json!({ "runId": run.id, "why": why.chars().take(500).collect::<String>() }),
        available_ms: system_now_ms(),
        key: Some(format!("run_failed:{}", run.id)),
    };
    if let Err(error) = db.add_event(tenant, &run.agent, event).await {
        tracing::warn!(%error, "could not tell an agent its run failed");
    }
}

/// A place under the tenant's concurrency limit, or a job error that tries again: for as long as it
/// takes when there is none, since a run whose job gave up would stay queued and keep its thread
/// from ever having another.
pub(super) async fn lease(db: &Database, tenant: &TenantCtx) -> Result<RunLease, JobError> {
    match db
        .acquire_run_lease(tenant, LEASE_MS, system_now_ms())
        .await
    {
        Ok(lease) => Ok(lease),
        Err(StoreError::QuotaExceeded(_)) => Err(JobError::Later(LEASE_WAIT)),
        Err(error) => Err(JobError::retry(error.to_string())),
    }
}
