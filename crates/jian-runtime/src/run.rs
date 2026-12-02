//! The agent loop: one run of an agent over a thread.
//!
//! The loop reads the thread ([`build_context`]), asks the model, writes what the model said to
//! the thread, runs the tools it called, and asks again, until the model answers without a tool
//! or the step limit is reached. It knows no HTTP and no job queue: it reads and writes through
//! the store, streams through a [`Provider`] and tells whoever listens through [`RunEvents`].
//!
//! # Who drives it
//!
//! The caller owns the things that must survive the loop being dropped: the [`MachineSlot`] (so
//! `machine_ms` can be read after a stop or a panic) and the cancel signal. Stopping a run is
//! dropping this future, which drops the model stream and the running tool with it; nothing here
//! needs to cooperate. Every write it makes is its own transaction, so a drop between two leaves
//! a consistent thread.
//!
//! # What the model sees
//!
//! Old history reaches the model as text (see `HistoryRow`); only this run's own steps are
//! structured tool calls and results, kept in memory, so a call never loses its result at the
//! edge of the context window. Each step reads the thread again: a message that arrived while
//! the run worked joins the next step, and a run that thinks it is done looks once more before it
//! stops.
use std::time::Duration;

mod asking;
mod calls;
mod files;
mod history;
mod loads;
mod looping;
mod plans;
mod step;
mod stream;
mod thread;
mod together;

use futures_util::future::BoxFuture;
use jian_core::{ModelPrice, ProviderKind};
use jian_llm::{Effort, Provider};
use jian_skills::Catalog;
use jian_store::{Database, Message, Objective, RunState, Subagent, TenantCtx};

use crate::in_run::compact_point;
use crate::tool::{MachineSlot, Tools};
use crate::tools::artifact_tools::ArtifactEvent;

/// The most tool calls one model step may make. More are dropped and the model is told.
const MAX_CALLS_PER_STEP: usize = 32;
/// The job kind of a run. The payload is `{"runId": "..."}` for a run that starts, and also
/// `"callId"` for the job that goes on after the call the run waited on was answered.
pub const RUN_KIND: &str = "agent.run";

/// The model of one run.
pub struct ModelRef<'a> {
    /// Where it streams from. Already behind the circuit breaker.
    pub provider: &'a dyn Provider,
    /// Which vendor it is, for the usage row.
    pub kind: ProviderKind,
    /// The provider's id of the model.
    pub model: &'a str,
    /// Its context window in tokens.
    pub context_window: u32,
    /// The most tokens it writes in one answer.
    pub max_output: u32,
    /// How hard it is asked to think; `None` for one that takes no level.
    pub effort: Option<Effort>,
    /// Whether it is asked to answer faster, at the vendor's higher price.
    pub fast: bool,
    /// What it costs, when that is known.
    pub price: Option<ModelPrice>,
    /// Whether it reads images, as far as is known.
    pub images: bool,
}

/// How a run is limited.
#[derive(Clone, Debug)]
pub struct RunConfig {
    /// Model calls a run may make.
    pub max_steps: u32,
    /// The most tokens the model may write in one step.
    pub max_output_tokens: u32,
    /// How long the run waits before it asks a model that failed again; each wait after it is
    /// twice as long, up to sixty of these.
    pub retry_wait: Duration,
    /// How long one step goes on asking a model that fails.
    pub retry_for: Duration,
    /// The IANA zone the agent is told the time in.
    pub time_zone: String,
}

impl Default for RunConfig {
    fn default() -> Self {
        Self {
            max_steps: 500,
            max_output_tokens: 64_000,
            retry_wait: Duration::from_secs(2),
            retry_for: Duration::from_mins(15),
            time_zone: "UTC".to_owned(),
        }
    }
}

/// What a run tells its listener as it goes.
#[derive(Clone, Debug)]
pub enum RunEvent {
    /// Some of the text the model is writing.
    Text(String),
    /// The text told since the last message is taken back: the model's answer broke off and is
    /// asked for again.
    Restarted,
    /// A message the run wrote to the thread: the model's step, or its tool results.
    Message(Message),
    /// The run moved between running and waiting.
    State(RunState),
    /// The run changed the thread's objective: its state now.
    Objective(Objective),
    /// The run started a subagent: its state now.
    Subagent(Subagent),
    /// An artifact tool wrote or is writing an artifact of the run's thread.
    Artifact(ArtifactEvent),
    /// It began or ended something else.
    Activity(Activity),
}

/// What a run is at, besides writing and using tools.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Activity {
    /// What its calls are for, in the model's own words.
    Doing(String),
    /// It turns the conversation into a summary.
    Summarizing,
    /// The summary is written.
    Summarized,
    /// The summary could not be written.
    NotSummarized,
    /// The model's provider did not answer: it waits, and asks again.
    Retrying,
    /// The provider answers again.
    Answering,
    /// The provider would not answer faster: it goes on at the usual speed.
    StandardSpeed,
}

/// Whoever listens to a run. It must not fail the run: a listener that cannot deliver drops
/// the event.
pub trait RunEvents: Send + Sync {
    /// Hears one event.
    fn emit(&self, event: RunEvent) -> BoxFuture<'_, ()>;
}

/// How a run ended when the loop itself did not fail.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The model answered.
    Done,
    /// The model asked the person something: the run is over, and only they go on from here.
    Asked,
    /// The run is parked on a call that has no answer yet, a subagent's report
    /// ([`Run::state`](jian_store::Run::state) is `waiting`). Nothing holds it: the answer queues the job that goes on, and
    /// [`Runner::run`] picks the run up again from that call.
    Waiting,
    /// A stop reached the run as it was about to wait.
    Stopped,
    /// The run cannot go on, for this reason.
    Failed(String),
}

/// Now in Unix milliseconds.
#[must_use]
pub fn system_now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Everything one run needs, borrowed from the caller.
pub struct Runner<'a> {
    /// The database.
    pub db: &'a Database,
    /// The tenant.
    pub ctx: &'a TenantCtx,
    /// The model.
    pub model: ModelRef<'a>,
    /// The tools.
    pub tools: &'a Tools,
    /// The skill library.
    pub catalog: &'a Catalog,
    /// The run's machine, which the caller keeps.
    pub machine: &'a MachineSlot,
    /// Who hears the run.
    pub events: &'a dyn RunEvents,
    /// Its limits.
    pub config: &'a RunConfig,
    /// The clock.
    pub now: fn() -> i64,
}

impl ModelRef<'_> {
    /// The size, in tokens, at which a conversation with this model is summarized at the latest.
    #[must_use]
    pub fn point(&self) -> u64 {
        compact_point(self.context_window)
    }
}
