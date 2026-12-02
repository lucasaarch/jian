//! What a tool is to the agent loop, and the registry of the ones a run has.
//!
//! A tool is a name, a schema the model reads, and a call. Two things are said up front so the
//! loop can act before it calls: whether the tool needs a machine (so the run wakes one only when
//! the first such tool is called) and whether a person must allow the call.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use futures_util::future::BoxFuture;
#[cfg(feature = "machines")]
use jian_exec::Place;
use jian_exec::{ExecError, Executor, Machine, Scope};
use jian_llm::{Part, TextBlock, ToolSpec};
use jian_skills::RunSkills;
use jian_store::{AgentId, Database, TenantCtx, ThreadId};
use serde_json::Value;

use crate::guard::Guarded;
use crate::in_run::THE_SCREEN;
use crate::run::RunEvents;

/// The machine of one run, woken the first time a tool asks for it and never twice.
///
/// It lives outside the loop's future, so whoever drives the loop can still read how long the
/// machine was awake when the loop is dropped by a stop or a panic.
pub struct MachineSlot {
    executor: Arc<dyn Executor>,
    scope: Scope,
    machine: tokio::sync::Mutex<Option<Arc<dyn Machine>>>,
    woke_at: Mutex<Option<Instant>>,
    /// Machine time the run spent in earlier jobs (it was parked on a subagent and resumed):
    /// each job has its own slot, and the run's recorded time must only ever grow.
    base_ms: u64,
    /// The version (mtime in ms) of each file this run read or wrote, by the path the model
    /// gave: an edit of a file that changed since is refused.
    versions: Mutex<HashMap<String, f64>>,
    /// Background commands this run started. Only the run that started one can read or stop it:
    /// ids are numbered here and a log is named after the run's own counter and the clock.
    jobs: Mutex<Vec<Job>>,
    /// Pictures a tool of this step took, for the model: a result holds none.
    seen: Mutex<Vec<Part>>,
}

/// A command left running in the background of the run's machine.
#[derive(Clone, Debug)]
pub(crate) struct Job {
    pub(crate) id: String,
    /// The process group the job runs in, to ask whether it lives and to stop it.
    pub(crate) group: String,
    /// Where it prints, and where it leaves its exit code (`<log>.exit`).
    pub(crate) log: String,
    /// It runs on the machine the run works on, and not on one it left.
    pub(crate) here: bool,
}

impl MachineSlot {
    /// A slot with nothing awake yet.
    #[must_use]
    pub fn new(executor: Arc<dyn Executor>, scope: Scope) -> Self {
        Self {
            executor,
            scope,
            machine: tokio::sync::Mutex::new(None),
            woke_at: Mutex::new(None),
            base_ms: 0,
            versions: Mutex::default(),
            jobs: Mutex::default(),
            seen: Mutex::default(),
        }
    }

    /// Shows the model a picture of the screen, in base64, after what the calls of the step return.
    pub fn show(&self, media_type: &str, data: String) {
        if let Ok(mut seen) = self.seen.lock() {
            seen.push(Part::Text(TextBlock::new(THE_SCREEN)));
            seen.push(Part::Image {
                media_type: media_type.to_owned(),
                data,
            });
        }
    }

    pub(crate) fn take_seen(&self) -> Vec<Part> {
        let mut seen = self.seen.lock().unwrap_or_else(PoisonError::into_inner);
        std::mem::take(&mut *seen)
    }

    pub(crate) fn version(&self, path: &str) -> Option<f64> {
        self.versions.lock().ok()?.get(path).copied()
    }

    pub(crate) fn set_version(&self, path: &str, mtime_ms: f64) {
        if let Ok(mut versions) = self.versions.lock() {
            versions.insert(path.to_owned(), mtime_ms);
        }
    }

    /// Records a job and gives it the next id of this run.
    pub(crate) fn add_job(&self, group: String, log: String) -> Option<Job> {
        let mut jobs = self.jobs.lock().ok()?;
        let job = Job {
            id: format!("job-{}", jobs.len() + 1),
            group,
            log,
            here: true,
        };
        jobs.push(job.clone());
        Some(job)
    }

    pub(crate) fn job(&self, id: &str) -> Option<Job> {
        self.jobs
            .lock()
            .ok()?
            .iter()
            .find(|job| job.here && job.id == id)
            .cloned()
    }

    /// The same slot for a run that already held a machine for `ms` before this job.
    #[must_use]
    pub fn with_base_ms(mut self, ms: u64) -> Self {
        self.base_ms = ms;
        self
    }

    /// The machine, waking it on the first call. Two tools asking at once wake one.
    pub async fn get(&self) -> Result<Arc<dyn Machine>, ExecError> {
        let mut awake = self.machine.lock().await;
        if let Some(machine) = awake.as_ref() {
            return Ok(Arc::clone(machine));
        }
        let machine: Arc<dyn Machine> = self.executor.open(&self.scope).await?.into();
        if let Ok(mut at) = self.woke_at.lock() {
            at.get_or_insert_with(Instant::now);
        }
        *awake = Some(Arc::clone(&machine));
        Ok(machine)
    }

    #[cfg(feature = "machines")]
    /// Whether there is more than one machine to work on, on or not.
    pub async fn several(&self) -> bool {
        self.executor.several(&self.scope).await
    }

    #[cfg(feature = "machines")]
    /// The places the run may work on now.
    pub async fn places(&self) -> Vec<Place> {
        self.executor.places(&self.scope).await
    }

    #[cfg(feature = "machines")]
    /// Moves the run, and its conversation, to the place `id`. What was read and what was started
    /// on the other is not here.
    pub(crate) async fn use_place(&self, id: &str) -> Result<(), ExecError> {
        self.executor.use_place(&self.scope, id).await?;
        *self.machine.lock().await = None;
        if let Ok(mut versions) = self.versions.lock() {
            versions.clear();
        }
        if let Ok(mut jobs) = self.jobs.lock() {
            for job in jobs.iter_mut() {
                job.here = false;
            }
        }
        Ok(())
    }

    /// How long the run's machine has been awake in milliseconds, earlier jobs included, at
    /// least 1 once it was woken here, and `None` when this job never woke it.
    #[must_use]
    pub fn machine_ms(&self) -> Option<u64> {
        let at = (*self.woke_at.lock().ok()?)?;
        let here = u64::try_from(at.elapsed().as_millis())
            .unwrap_or(u64::MAX)
            .max(1);
        Some(self.base_ms.saturating_add(here))
    }
}

/// What a tool may reach while it runs.
pub struct ToolEnv<'a> {
    /// The database.
    pub db: &'a Database,
    /// The tenant.
    pub ctx: &'a TenantCtx,
    /// The agent that runs.
    pub agent: &'a AgentId,
    /// The thread it runs in.
    pub thread: &'a ThreadId,
    /// The run, which a tool that makes other work for it keys that work by.
    pub run: &'a str,
    /// The model's id for the call being run: unchanged when the call is run again after the
    /// run waited on it.
    pub call_id: &'a str,
    /// The skills the run offers.
    pub skills: &'a RunSkills,
    /// The run's machine.
    pub machine: &'a MachineSlot,
    /// Whoever listens to the run, for a tool that makes something the person should see now.
    pub events: &'a dyn RunEvents,
    /// The most of a result the model is given, in bytes.
    pub room: usize,
    /// Now, in Unix milliseconds.
    pub now_ms: i64,
    /// The IANA zone the agent is told the time in.
    pub zone: &'a str,
}

/// What a tool belongs with, which decides whether a request has it from the start.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Family {
    /// Every request has it: ordinary work needs it before it could be looked for.
    Core,
    /// One of a small set that is used together, and loaded together.
    Group {
        /// What the model reads of the set.
        name: &'static str,
        /// Words someone may look for it by that its tools do not say.
        words: &'static str,
    },
    /// A tool of a connected account, loaded alone: an account may have a thousand.
    Account(String),
}

/// Jian's own tools that may run beside one another. One that is not here, nor says so itself
/// ([`Tool::parallel`]), runs alone, whatever it declares: a browser's page or a wait is read in
/// order.
const PARALLEL: [&str; 10] = [
    "read_file",
    "list_directory",
    "find_files",
    "search_files",
    "skill",
    "read_result",
    "read_artifact",
    "read_artifact_sharing",
    "people_find",
    "person_get",
];

/// A tool the model may call. The `Err` of a call is text for the model: it reads it as the
/// tool's failure and may try something else.
pub trait Tool: Send + Sync {
    /// The name the model calls it by.
    fn name(&self) -> &'static str;

    /// What the model reads of it.
    fn spec(&self) -> ToolSpec;

    /// Whether it runs on the run's machine. Such a tool wakes the machine on its first call.
    fn needs_machine(&self) -> bool;

    /// Whether the tool only reads: it changes nothing, here or on the machine. A run that may
    /// only suggest (a wake of an agent in `suggest` mode) has these and no other. The default
    /// is no, so a new tool is out of such a run until someone says it is safe.
    fn read_only(&self) -> bool {
        false
    }

    /// How the guard rail takes the tool: every call of one that is not [`Guarded::No`] is
    /// checked before it runs.
    fn guarded(&self) -> Guarded {
        Guarded::No
    }

    /// Whether a plan (`use_tools`) may call it. Its arguments and its result are then not read by
    /// the model, so the default is no: a tool that runs commands, shows what the machine holds,
    /// starts other work or waits stays out until someone says it is safe.
    fn composable(&self) -> bool {
        false
    }

    /// Whether it may run beside others of a step that may too. Only for a tool that reads, and
    /// whose answer does not depend on when among them it is asked.
    fn parallel(&self) -> bool {
        self.read_only() && PARALLEL.contains(&self.name())
    }

    /// What it belongs with. The default is in every request: a tool is never out of reach
    /// because nobody said where it goes.
    fn family(&self) -> Family {
        Family::Core
    }

    /// Runs the call.
    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>>;

    /// What the loop runs: the call, or `Ok(None)` when it cannot answer yet and the run must
    /// park on it until something outside ends the wait (a subagent's report). The loop runs the
    /// call again, with the same [`ToolEnv::call_id`], when it goes on, so a tool that can wait
    /// must find what it started the first time. Most tools just call.
    fn settle<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<Option<String>, String>> {
        Box::pin(async move { self.call(input, env).await.map(Some) })
    }
}

/// The tools a run has.
#[derive(Clone, Default)]
pub struct Tools(Vec<Arc<dyn Tool>>);

impl Tools {
    /// No tools.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a tool.
    #[must_use]
    pub fn with(mut self, tool: Arc<dyn Tool>) -> Self {
        self.0.push(tool);
        self
    }

    /// Adds several tools.
    #[must_use]
    pub fn with_all(mut self, tools: impl IntoIterator<Item = Arc<dyn Tool>>) -> Self {
        self.0.extend(tools);
        self
    }

    /// The same set without the tools called `names`.
    #[must_use]
    pub fn without(mut self, names: &[&str]) -> Self {
        self.0.retain(|tool| !names.contains(&tool.name()));
        self
    }

    /// The same set with only the tools that [`read_only`](Tool::read_only).
    #[must_use]
    pub fn read_only(mut self) -> Self {
        self.0.retain(|tool| tool.read_only());
        self
    }

    /// Whether a plan has anything to call.
    pub(crate) fn any_composable(&self) -> bool {
        self.0.iter().any(|tool| tool.composable())
    }

    /// One tool by name.
    #[must_use]
    pub fn get(&self, name: &str) -> Option<&Arc<dyn Tool>> {
        self.0.iter().find(|tool| tool.name() == name)
    }

    /// The names, which go to the model and to the skills filter alike.
    #[must_use]
    pub fn names(&self) -> Vec<&'static str> {
        self.0.iter().map(|tool| tool.name()).collect()
    }

    /// What the model reads of each.
    #[must_use]
    pub fn specs(&self) -> Vec<ToolSpec> {
        self.0.iter().map(|tool| tool.spec()).collect()
    }
}
