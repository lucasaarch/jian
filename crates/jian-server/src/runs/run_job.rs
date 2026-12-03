//! The job that runs an agent in a thread, `agent.run`.
//!
//! The loop is [`jian_runtime::Runner`]; this is what a gateway adds: the claim that makes a run
//! start once, the model and machine it is given, who hears it (the home's own feed of
//! threads), a stop that cuts the model's stream or the running tool, and the guard that turns a
//! panic into a `failed` run while the other tenants' runs go on.
//!
//! A run that was already `running` when its job came back (the process died) is not redone: its
//! tools may have had effects, so it ends `failed`.
//!
//! No run waits for a person to allow a tool: agents are bots. A run that waits for a subagent's
//! report holds no job and no worker: its job ends with the run parked as `waiting`. The report
//! queues a job of the same kind with the run's `callId` in the payload
//! ([`crate::agents::subagents`]); it takes the run back to `running` and goes on from the call,
//! which, run again, answers with the report. A second job for the same call finds the run no
//! longer waiting on it and does nothing.
//!
//! A run that ends `done` while its thread has an open objective queues the next one
//! ([`crate::runs::auto_continue`]); one that ends `failed` or `stopped` does not.
//!
//! A run that ends `done` in the thread of a chat channel sends what it said to that chat
//! ([`crate::ChannelHub::deliver_answer`]), once: the run is terminal after it.

mod listener;
mod tools;
mod turn;

use listener::{Finish, Listener};
use tools::tools_for;

use std::future::pending;
use std::sync::Arc;
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_browser::Sessions;
use jian_exec::{Executor, Scope};
use jian_plugin_api::PluginRegistry;
pub use jian_runtime::RUN_KIND;
use jian_runtime::{MachineSlot, ModelRef, Outcome, RunConfig, Runner, system_now_ms};
use jian_skills::Catalog;
#[cfg(any(feature = "computer-use", feature = "machines"))]
use jian_store::RunOrigin;
use jian_store::{Database, Run, TenantCtx};

use tokio::sync::broadcast;

use crate::channels::hub::ChannelHub;
use crate::connectors::plugin_tools::Plugins;
use crate::events::bus::EventBus;
use crate::http::guard::catching;
#[cfg(any(feature = "computer-use", feature = "machines"))]
use crate::machines::computer_tools::seat;
#[cfg(feature = "computer-use")]
use crate::machines::computer_tools::{Computer, computer_tool};
#[cfg(feature = "machines")]
use crate::machines::computer_tools::{Remote, machine_screen_tool};
use crate::runs::working::Working;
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
    /// The screens of the connected machines, where the hub is known.
    #[cfg(feature = "machines")]
    screens: Option<Arc<Remote>>,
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
            #[cfg(feature = "machines")]
            screens: None,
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

    /// The same with the screens of the machines connected to `hub`: a run that someone asked for
    /// gets `computer` when its conversation works on a machine that has one.
    #[cfg(feature = "machines")]
    #[must_use]
    pub fn with_machine_screens(mut self, hub: crate::MachineHub) -> Self {
        self.screens = Some(Remote::new(hub));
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
        #[cfg(any(feature = "computer-use", feature = "machines"))]
        let tools = self.with_screen(tools, db, ctx, run, model).await;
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
        #[cfg(any(feature = "computer-use", feature = "machines"))]
        if !matches!(finish, Finish::Waiting) {
            let seat = seat(run.agent.as_str(), run.thread.as_str());
            #[cfg(feature = "computer-use")]
            if let Some(computer) = &self.computer {
                computer.leave(&run.id, &seat).await;
            }
            #[cfg(feature = "machines")]
            if let Some(screens) = &self.screens {
                screens.leave(&run.id, &seat).await;
            }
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
    /// Offers `computer` where the run may use a screen: the gateway's own where the host gave
    /// one, else the one of the machine the conversation works on.
    #[cfg(any(feature = "computer-use", feature = "machines"))]
    async fn with_screen(
        &self,
        tools: jian_runtime::Tools,
        db: &Database,
        ctx: &TenantCtx,
        run: &Run,
        model: &Model,
    ) -> jian_runtime::Tools {
        if !(model.tools && model.images) {
            return tools;
        }
        #[cfg(feature = "computer-use")]
        if let Some(computer) = &self.computer {
            return if may_use_screen(db, ctx, run).await {
                tools.with(computer_tool(computer))
            } else {
                tools
            };
        }
        #[cfg(feature = "machines")]
        if let Some(screens) = &self.screens
            && may_use_screen(db, ctx, run).await
            && screens.offered(db, ctx, run).await
        {
            return tools.with(machine_screen_tool(screens));
        }
        tools
    }

    /// Resolves when the person took back the screen `run` was using.
    async fn interrupted(&self, run: &Run) {
        #[cfg(feature = "computer-use")]
        if let Some(computer) = &self.computer {
            return computer.interrupted(&run.id).await;
        }
        #[cfg(feature = "machines")]
        if let Some(screens) = &self.screens {
            return screens.interrupted(&run.id).await;
        }
        let _ = run;
        pending::<()>().await;
    }
}

/// Whether the screen may be used by `run`: one that someone asked for, and not a subagent of it,
/// as there is one screen and one pointer of the agent to follow.
#[cfg(any(feature = "computer-use", feature = "machines"))]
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

impl JobHandler for AgentRunner {
    fn handle(&self, context: JobContext) -> BoxFuture<'_, Result<(), JobError>> {
        Box::pin(self.handle_run(context))
    }
}
