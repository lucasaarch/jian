//! The job that runs an agent in a thread, `agent.run`.
//!
//! The loop is [`jian_runtime::Runner`]; this is what a gateway adds: the claim that makes a run
//! start once, the model and machine it is given, who hears it (only the people who see the
//! thread), a stop that cuts the model's stream or the running tool, and the guard that turns a
//! panic into a `failed` run while the other tenants' runs go on.
//!
//! A run that was already `running` when its job came back (the process died) is not redone: its
//! tools may have had effects, so it ends `failed`.
//!
//! No run waits for a person to allow a tool: agents are bots. A run that waits for a subagent's
//! report holds no job and no worker: its job ends with the run parked as `waiting`. The report
//! queues a job of the same kind with the run's `callId` in the payload ([`crate::subagents`]);
//! it takes the run back to `running` and goes on from the call, which, run again, answers with
//! the report. A second job for the same call finds the run no longer waiting on it and does
//! nothing.
//!
//! A run that ends `done` while its thread has an open objective queues the next one
//! ([`crate::auto_continue`]); one that ends `failed` or `stopped` does not.
//!
//! A run that ends `done` in the thread of a chat channel sends what it said to that chat
//! ([`crate::ChannelHub::deliver_answer`]), once: the run is terminal after it.

use std::future::pending;
use std::sync::Arc;
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_browser::Sessions;
use jian_core::ThreadKind;
use jian_exec::{Executor, Scope};
use jian_plugin_api::PluginRegistry;
use jian_protocol::artifacts::ArtifactWriting;
use jian_protocol::client::DeltaPayload;
use jian_protocol::runs::{ActivityKind, AgentActivity, RunDelta};
pub use jian_runtime::RUN_KIND;
#[cfg(feature = "machines")]
use jian_runtime::machine_tool;
use jian_runtime::{
    ARTIFACT_TOOLS, ASK, Activity, ArtifactEvent, MAX_SUBAGENT_DEPTH, MachineSlot, ModelRef,
    OBJECTIVE_TOOLS, Outcome, RunConfig, RunEvent, RunEvents, Runner, SCHEDULE_TOOLS,
    SUBAGENT_TOOLS, WAKE_TOOLS, queue_compaction_if_due, standard_tools, system_now_ms,
};
use jian_skills::Catalog;
use jian_store::{
    Database, NewEvent, ObjectiveState, Proactivity, RUN_FAILED_EVENT, Run, RunLease, RunOrigin,
    RunState, StoreError, SubagentTier, TenantCtx,
};

use serde_json::json;
use tokio::sync::broadcast;

use crate::artifact_events::{announce_created_with, announce_reshared, announce_version};
use crate::auto_continue::{after_run, still_wanted};
use crate::browser_tools::browser_tools;
use crate::channel_hub::ChannelHub;
#[cfg(feature = "computer-use")]
use crate::computer_tools::{Computer, computer_tool, seat};
use crate::events::EventBus;
use crate::guard::catching;
use crate::objectives::objective_view;
use crate::people_tools::{people_tools, stranger_tools};
use crate::plugins::Plugins;
use crate::runs::run_view;
use crate::subagents::{report_back, subagent_view};
use crate::working::{Ended, Left, Working};
use crate::workspace::{announce_with, message_view};
use crate::{JobContext, JobError, JobHandler, Model, ModelSource};

/// How long a run holds its place under the tenant's concurrency limit. Long, because it is
/// given back when the run ends, and only a crash leaves it to expire.
const LEASE_MS: i64 = 60 * 60 * 1000;

/// How long a run over the concurrency limit waits before it asks for a place again.
const LEASE_WAIT: Duration = Duration::from_millis(500);

/// How often a running run looks for a stop nobody told it of. A stop is told at once, on any
/// instance; this is how long one whose notice was lost takes to be found.
const STOP_POLL: Duration = Duration::from_secs(2);

/// Runs the agent runs of the jobs it is given.
pub struct AgentRunner {
    models: Arc<dyn ModelSource>,
    executor: Arc<dyn Executor>,
    events: Arc<dyn EventBus>,
    catalog: Arc<Catalog>,
    config: RunConfig,
    plugins: Plugins,
    /// The pages the runs hold, when this gateway has a browser: only then do runs get its tools.
    browser: Option<Arc<Sessions>>,
    /// The chat connections this instance holds, when it holds any: where a run's answer goes
    /// in a channel thread.
    channels: Option<ChannelHub>,
    working: Working,
    /// The screen of this computer, where there is one to use.
    #[cfg(feature = "computer-use")]
    computer: Option<Arc<Computer>>,
}

impl AgentRunner {
    /// A runner that answers with the models `models` gives, wakes machines through `executor`
    /// and tells `events` what the runs do.
    #[must_use]
    pub fn new(
        models: Arc<dyn ModelSource>,
        executor: Arc<dyn Executor>,
        events: Arc<dyn EventBus>,
    ) -> Self {
        Self {
            models,
            executor,
            events,
            catalog: Arc::new(Catalog::core()),
            config: RunConfig::default(),
            plugins: Plugins::new(PluginRegistry::new()),
            browser: None,
            channels: None,
            working: Working::default(),
            #[cfg(feature = "computer-use")]
            computer: None,
        }
    }

    /// The same sending the answer of a run in a chat thread back through `channels`.
    #[must_use]
    pub fn with_channels(mut self, channels: ChannelHub) -> Self {
        self.channels = Some(channels);
        self
    }

    /// The same with the plugins of this build: a run gets the tools of the connector accounts
    /// its agent reaches, for the plugins named here.
    #[must_use]
    pub fn with_plugins(mut self, registry: PluginRegistry) -> Self {
        self.plugins = Plugins::new(registry);
        self
    }

    /// The same with a ready set of plugins, for a caller that chose the edition's network
    /// rules itself ([`Plugins::in_edition`]).
    #[must_use]
    pub fn with_plugin_set(mut self, plugins: Plugins) -> Self {
        self.plugins = plugins;
        self
    }

    /// The same with a browser: a run gets the `browser_*` tools, over pages kept in `sessions`.
    #[must_use]
    pub fn with_browser(mut self, sessions: Arc<Sessions>) -> Self {
        self.browser = Some(sessions);
        self
    }

    /// The same with the screen of this computer: a run that someone asked for gets `computer`.
    #[cfg(feature = "computer-use")]
    #[must_use]
    pub fn with_computer(mut self, computer: Arc<Computer>) -> Self {
        self.computer = Some(computer);
        self
    }

    /// The same saying to `working` which agents are at work.
    #[must_use]
    pub fn with_working(mut self, working: Working) -> Self {
        self.working = working;
        self
    }

    /// The same telling agents the time in this IANA zone.
    #[must_use]
    pub fn with_time_zone(mut self, zone: &str) -> Self {
        zone.clone_into(&mut self.config.time_zone);
        self
    }

    /// The same with other limits.
    #[must_use]
    pub fn with_config(mut self, config: RunConfig) -> Self {
        self.config = config;
        self
    }

    async fn run(&self, db: &Database, ctx: &TenantCtx, run: &Run, model: &Model) -> Finish {
        let scope = Scope {
            tenant: ctx.id().to_string(),
            agent: run.agent.to_string(),
            run: run.id.clone(),
            thread: run.thread.to_string(),
        };
        let machine = MachineSlot::new(self.executor.clone(), scope)
            .with_base_ms(u64::try_from(run.machine_ms).unwrap_or(0));
        let tools = if model.tools {
            tools_for(
                db,
                ctx,
                run,
                &self.plugins,
                self.browser.as_ref(),
                self.channels.as_ref(),
                &machine,
            )
            .await
        } else {
            jian_runtime::Tools::new()
        };
        #[cfg(feature = "computer-use")]
        let tools = match &self.computer {
            Some(computer) if model.tools && model.images && may_use_screen(db, ctx, run).await => {
                tools.with(computer_tool(computer))
            }
            _ => tools,
        };
        let listener = Listener {
            db,
            ctx,
            events: self.events.as_ref(),
            run,
        };
        let runner = Runner {
            db,
            ctx,
            model: model_ref(model),
            tools: &tools,
            catalog: &self.catalog,
            machine: &machine,
            events: &listener,
            config: &self.config,
            now: system_now_ms,
        };
        // Before the first look, so a stop asked between that and the waiting is heard.
        let mut notices = db.run_stop_notices();
        let stopped = async {
            while !db.run_stop_requested(ctx, &run.id).await.unwrap_or(false) {
                // Either way the row is what says it: a notice is only a reason to look.
                let _ = tokio::time::timeout(STOP_POLL, told_to_stop(&mut notices, &run.id)).await;
            }
        };
        let work = async {
            tokio::select! {
                result = runner.run(run) => Some(result),
                () = stopped => None,
                () = self.interrupted(run) => None,
            }
        };
        let finish = match Box::pin(catching(ctx.id(), "agent run", work)).await {
            Some(Some(Ok(Outcome::Done))) => Finish::Done,
            Some(Some(Ok(Outcome::Asked))) => Finish::Asked,
            Some(Some(Ok(Outcome::Waiting))) => Finish::Waiting,
            Some(Some(Ok(Outcome::Failed(why)))) => Finish::Failed(why),
            Some(Some(Err(error))) => Finish::Failed(format!("the run could not go on: {error}")),
            Some(Some(Ok(Outcome::Stopped)) | None) => Finish::Stopped,
            None => Finish::Failed("the run crashed".to_owned()),
        };
        if let Some(sessions) = &self.browser
            && !matches!(finish, Finish::Waiting)
        {
            let key = format!("{}/{}/{}", ctx.id(), run.agent, run.thread);
            sessions.leave(&key, &run.id).await;
        }
        #[cfg(feature = "computer-use")]
        if let Some(computer) = &self.computer
            && !matches!(finish, Finish::Waiting)
        {
            let seat = seat(run.agent.as_str(), run.thread.as_str());
            computer.leave(&run.id, &seat).await;
        }
        // Read after the loop is gone, however it went: the slot outlives it.
        if let Some(ms) = machine.machine_ms()
            && let Err(error) = db.record_run_machine(ctx, &run.id, ms).await
        {
            tracing::warn!(%error, "could not record a run's machine time");
        }
        finish
    }
}

impl AgentRunner {
    /// Resolves when the person took back the screen `run` was using.
    async fn interrupted(&self, run: &Run) {
        #[cfg(feature = "computer-use")]
        if let Some(computer) = &self.computer {
            return computer.interrupted(&run.id).await;
        }
        let _ = run;
        pending::<()>().await;
    }
}

/// Whether the screen may be used by `run`: one that someone asked for, and not a subagent of it,
/// as there is one screen and one pointer of the agent to follow.
#[cfg(feature = "computer-use")]
async fn may_use_screen(db: &Database, ctx: &TenantCtx, run: &Run) -> bool {
    !matches!(run.origin, RunOrigin::Wake | RunOrigin::Stranger)
        && matches!(db.subagent_depth(ctx, &run.thread).await, Ok(0))
}

/// Waits for a notice that may be about `run`.
async fn told_to_stop(notices: &mut broadcast::Receiver<String>, run: &str) {
    loop {
        match notices.recv().await {
            Ok(id) if id == run => return,
            Ok(_) => {}
            // Some were missed: one of them may have been this run's.
            Err(broadcast::error::RecvError::Lagged(_)) => return,
            Err(broadcast::error::RecvError::Closed) => pending().await,
        }
    }
}

fn model_ref(model: &Model) -> ModelRef<'_> {
    ModelRef {
        provider: model.provider.as_ref(),
        kind: model.kind,
        model: &model.model,
        context_window: model.context_window,
        max_output: model.max_output,
        effort: model.effort,
        fast: model.fast,
        price: model.price,
        images: model.images,
    }
}

enum Finish {
    Done,
    /// Done, with a question to the person: nothing goes on by itself before they answer.
    Asked,
    /// Parked on a call: the run is `waiting` already and holds nothing.
    Waiting,
    Failed(String),
    Stopped,
}

/// Tells the people who see the thread what the run does.
struct Listener<'a> {
    db: &'a Database,
    ctx: &'a TenantCtx,
    events: &'a dyn EventBus,
    run: &'a Run,
}

impl Listener<'_> {
    async fn state(&self) {
        match self.db.run_by_id(self.ctx, &self.run.id).await {
            Ok(Some(run)) => self.send(DeltaPayload::RunUpdated(run_view(&run))).await,
            Ok(None) => {}
            Err(error) => tracing::warn!(%error, "could not read a run to announce it"),
        }
    }

    async fn send(&self, payload: DeltaPayload) {
        announce_with(
            self.db,
            self.events,
            self.ctx,
            &self.run.thread,
            None,
            payload,
        )
        .await;
    }
}

impl Listener<'_> {
    /// What an artifact tool did: the writing goes to the thread's audience, what was saved to
    /// whoever sees the artifact.
    async fn artifact(&self, event: ArtifactEvent) {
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
                announce_created_with(self.db, self.events, self.ctx, &artifact).await;
            }
            ArtifactEvent::Version { artifact, version } => {
                announce_version(self.db, self.events, self.ctx, &artifact, &version).await;
            }
            ArtifactEvent::Shared { artifact, before } => {
                announce_reshared(self.db, self.events, self.ctx, &artifact, &before).await;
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

/// The agent's own memory, which is told and kept in its conversations.
const MEMORY_TOOLS: [&str; 3] = ["remember", "recall", "forget"];

/// The same set with what a subagent's work needs: it answers the run that asked, so it keeps
/// nothing of its own for later, meets no people and makes nothing for one to look at.
fn for_a_subagent(tools: jian_runtime::Tools) -> jian_runtime::Tools {
    let people = people_tools(None);
    let people: Vec<&str> = people.iter().map(|tool| tool.name()).collect();
    tools
        .without(&OBJECTIVE_TOOLS)
        .without(&MEMORY_TOOLS)
        .without(&ARTIFACT_TOOLS)
        .without(&WAKE_TOOLS)
        .without(&[ASK])
        .without(&people)
}

/// The tools a run has. A subagent has those its work may need (`for_a_subagent`), and one
/// at the deepest level hands nothing on. A run a wake started (`origin = wake`)
/// has every tool only when its agent is in `act` mode; otherwise it has the read-only ones, so
/// what it says is a suggestion. This is a filter on the tool list, not a line in a prompt: a
/// call to a tool outside it is refused as an unknown tool. What cannot be read is taken the
/// strict way: the run gets less, never more. A scheduled run (`origin = schedule`) is work a
/// person authorised and keeps every tool in every mode, `off` included. A run for someone the
/// agent does not know (`origin = stranger`) has `tell_creator` and nothing else: no tool that
/// reads or changes data, and none of the plugins'. The cut is made before anything is added, so
/// a tool added later cannot reach it.
async fn tools_for(
    db: &Database,
    ctx: &TenantCtx,
    run: &Run,
    plugins: &Plugins,
    browser: Option<&Arc<Sessions>>,
    channels: Option<&ChannelHub>,
    machine: &MachineSlot,
) -> jian_runtime::Tools {
    if run.origin == RunOrigin::Stranger {
        return stranger_tools(channels.cloned());
    }
    let depth = db
        .subagent_depth(ctx, &run.thread)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(%error, "could not read a thread's depth; giving the run fewer tools");
            MAX_SUBAGENT_DEPTH
        });
    // The plugins' tools join before the read-only cut: a run that may only suggest keeps the
    // ones their plugin declared `read_only`, and no other.
    let mut tools = standard_tools()
        .with_all(plugins.tools(db, ctx, &run.agent).await)
        .with_all(people_tools(channels.cloned()));
    if let Some(sessions) = browser {
        let asked = run.origin != RunOrigin::Wake;
        tools = tools.with_all(browser_tools(sessions, asked));
    }
    if run.origin == RunOrigin::Wake {
        let mode = db
            .agent_proactivity(ctx, &run.agent)
            .await
            .map_or(Proactivity::Suggest, |config| config.mode);
        if mode != Proactivity::Act {
            tools = tools.read_only();
        }
    }
    if depth > 0 {
        tools = for_a_subagent(tools);
    }
    // A schedule is what a person asked for, and theirs: a run nobody asked for makes none, or one
    // would make others, and where there are two people it is nobody's to say whose it is.
    let asked = depth == 0 && matches!(run.origin, RunOrigin::Message | RunOrigin::Continue);
    if !asked || !matches!(db.only_person_in(ctx, &run.thread).await, Ok(Some(_))) {
        tools = tools.without(&SCHEDULE_TOOLS);
    }
    // A chat of an outside app has only text: nobody there could pick.
    let chat = db.thread_kind(ctx, &run.thread).await;
    if !matches!(chat, Ok(Some(ThreadKind::Dm | ThreadKind::Group))) {
        tools = tools.without(&[ASK]);
    }
    // By what the workspace has, and not by what is on just now: a tool that comes and goes
    // changes the request from its start, and none of it is read from the cache then.
    #[cfg(not(feature = "machines"))]
    let _ = machine;
    #[cfg(feature = "machines")]
    if machine.several().await
        && db
            .only_its_maker_is_there(ctx, &run.thread, &run.agent)
            .await
            .unwrap_or(false)
    {
        tools = tools.with(machine_tool(depth == 0));
    }
    if depth >= MAX_SUBAGENT_DEPTH {
        tools = tools.without(&SUBAGENT_TOOLS);
    }
    tools
}

async fn end(db: &Database, ctx: &TenantCtx, run: &Run, state: RunState, why: Option<&str>) {
    if let Err(error) = db.set_run_state(ctx, &run.id, state, why).await {
        tracing::warn!(%error, "could not record how a run ended");
    }
}

impl AgentRunner {
    async fn handle_run(&self, context: JobContext) -> Result<(), JobError> {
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
    async fn go_on(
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
    async fn resume(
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
    async fn drive(&self, db: &Database, tenant: &TenantCtx, run: &Run, lease: &RunLease) {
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
        if self.working.heard()
            && let Err(error) = self.tell_the_host(db, tenant, run, &finish).await
        {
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
    async fn tell_the_host(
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
        let Some(known) = db.agent_for_run(tenant, agent).await? else {
            return Ok(());
        };
        self.working.ended(Ended {
            agent: agent.to_string(),
            name: known.name,
            thread: thread.to_string(),
            left,
        });
        Ok(())
    }
}

/// How much model a subagent's run was said to need; `None` for any other run. One that cannot be
/// read is the middle one, which is never above what the agent itself answers with.
async fn subagent_tier(db: &Database, tenant: &TenantCtx, run: &Run) -> Option<SubagentTier> {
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
async fn say_on_schedule(db: &Database, tenant: &TenantCtx, run: &Run, error: Option<&str>) {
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
async fn tell_the_agent_it_failed(db: &Database, tenant: &TenantCtx, run: &Run, why: &str) {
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
async fn lease(db: &Database, tenant: &TenantCtx) -> Result<RunLease, JobError> {
    match db
        .acquire_run_lease(tenant, LEASE_MS, system_now_ms())
        .await
    {
        Ok(lease) => Ok(lease),
        Err(StoreError::QuotaExceeded(_)) => Err(JobError::Later(LEASE_WAIT)),
        Err(error) => Err(JobError::retry(error.to_string())),
    }
}

impl JobHandler for AgentRunner {
    fn handle(&self, context: JobContext) -> BoxFuture<'_, Result<(), JobError>> {
        Box::pin(self.handle_run(context))
    }
}
