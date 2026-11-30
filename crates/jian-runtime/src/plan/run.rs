//! Running a plan: its calls, in order or side by side, within what it may spend.
//!
//! Calls are awaited here and never spawned. Dropping the future this returns is how a run is
//! stopped, and it drops every call in flight with it.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::StreamExt;
use futures_util::future::{BoxFuture, join_all};
use futures_util::stream;
use serde_json::Value;
use tokio::sync::Semaphore;

use super::PlanError;
use super::eval::{Eval, Names};
use super::kept::{KEPT_BYTES, Kept};
use super::meter::{Meter, TEXT_BYTES};
use super::read::{Plan, Step, read};
use super::report::{self, Tally};
use super::value::Val;

/// What one plan may do, beside what its expressions may cost.
pub(crate) struct Limits {
    pub(crate) steps: usize,
    pub(crate) calls: usize,
    /// Reading calls that run at once.
    pub(crate) at_once: usize,
    pub(crate) time: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            steps: 20,
            calls: 100,
            at_once: 8,
            time: Duration::from_secs(120),
        }
    }
}

/// Whether a plan may call a tool.
pub(crate) enum Found {
    Ready {
        /// It changes nothing, so several of it may run at once and one that fails harms nobody.
        read_only: bool,
        /// The arguments it cannot do without.
        required: Vec<String>,
    },
    /// It may not, in words that say what to call in its place.
    Not(String),
}

/// How a call went wrong.
#[derive(Debug)]
pub(crate) enum CallError {
    /// The tool failed, in its own words.
    Failed(String),
    /// The call was not made, and the plan must not go on: the guard rail refused it, or the run
    /// is over a limit of its own.
    Refused(String),
}

/// The only way out of a plan. Whoever implements it makes a plan's call through everything a
/// direct call goes through.
pub(crate) trait Calls: Send + Sync {
    /// Whether a plan of this run may call `tool`.
    fn find(&self, tool: &str) -> Found;

    /// How `tool` is called, in one line.
    fn signature(&self, tool: &str) -> String;

    /// Calls it.
    fn call<'a>(&'a self, tool: &'a str, input: Value) -> BoxFuture<'a, Result<String, CallError>>;

    /// The whole of a result that was kept when it was cut, by the id the cut names. `None` when
    /// there is none by that id for this run to read.
    fn result<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Option<String>, CallError>>;
}

/// Runs the plan in `input` and gives the model what it asked for, in at most about `room` bytes.
pub(crate) async fn run_plan(
    input: &Value,
    calls: &dyn Calls,
    kept: &Mutex<Kept>,
    room: usize,
    limits: &Limits,
) -> Result<String, String> {
    let names = held(kept).names();
    let plan =
        read(input, calls, &names, limits).map_err(|why| format!("{why}\nNothing was called."))?;
    let running = Running {
        calls,
        kept,
        limits,
        gate: Semaphore::new(limits.at_once.max(1)),
        state: Mutex::new(State {
            meter: Meter::default(),
            names,
            calls: 0,
            bytes: 0,
            tallies: Vec::new(),
        }),
    };
    let ended = tokio::time::timeout(limits.time, running.go(&plan, room)).await;
    let why = match ended {
        Ok(Ok(text)) => return Ok(text),
        Ok(Err(why)) => why,
        Err(_) => format!("the plan ran past its {} seconds", limits.time.as_secs()),
    };
    // What was done comes first to be kept whole: it is what keeps it from being done twice.
    let done = report::done(&held(&running.state).tallies);
    let why = report::start(&why, room.saturating_sub(done.len()));
    Err(format!("{why}\n{done}"))
}

struct State {
    meter: Meter,
    names: Names,
    calls: usize,
    /// What this plan's results take.
    bytes: u64,
    tallies: Vec<Tally>,
}

struct Running<'a> {
    calls: &'a dyn Calls,
    kept: &'a Mutex<Kept>,
    limits: &'a Limits,
    gate: Semaphore,
    state: Mutex<State>,
}

/// Never held across an await: a plan that is dropped lets go of it.
fn held<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl State {
    /// Evaluates within the plan's budget.
    fn eval<T>(
        &mut self,
        work: impl FnOnce(&mut Eval<'_>) -> super::Result<T>,
    ) -> super::Result<T> {
        let names = &self.names;
        self.meter.timed(|meter| work(&mut Eval::new(meter, names)))
    }

    fn eval_of<T>(
        &mut self,
        item: &Val,
        index: usize,
        work: impl FnOnce(&mut Eval<'_>) -> super::Result<T>,
    ) -> super::Result<T> {
        let names = &self.names;
        self.meter.timed(|meter| {
            let mut eval = Eval::new(meter, names)
                .with("item", item.clone())
                .with("index", Val::count(index));
            work(&mut eval)
        })
    }

    /// Takes a result in, as JSON when it is.
    fn take(&mut self, text: &str) -> super::Result<Val> {
        let value = result_value(text);
        self.bytes = self.bytes.saturating_add(value.weight());
        if self.bytes > KEPT_BYTES {
            return Err(PlanError::Budget("16 MiB in what its calls return"));
        }
        Ok(value)
    }
}

/// A result as a value. One that is not JSON, or is more JSON than a plan holds, is text.
fn result_value(text: &str) -> Val {
    let trimmed = text.trim_start();
    if trimmed.starts_with(['{', '['])
        && let Ok(json) = serde_json::from_str::<Value>(trimmed)
        && let Ok(value) = Val::from_json(json)
    {
        return value;
    }
    Val::text(text)
}

impl Running<'_> {
    async fn go(&self, plan: &Plan, room: usize) -> Result<String, String> {
        let mut rest = plan.steps.as_slice();
        while let Some(first) = rest.first() {
            // Reading steps that do not need one another run side by side; one that changes
            // something waits for all before it and holds all after it.
            let mut together = 1;
            if first.read_only {
                while let Some(next) = rest.get(together)
                    && next.read_only
                    && rest[..together]
                        .iter()
                        .all(|step| !next.uses.contains(step.name.as_str()))
                {
                    together += 1;
                }
            }
            let (now, later) = rest.split_at(together);
            let at: Vec<usize> = now.iter().map(|step| self.announce(step)).collect();
            let done = join_all(now.iter().zip(at).map(|(step, at)| self.step(step, at))).await;
            for result in done {
                result?;
            }
            rest = later;
            // An expression of the next steps may compute for long: others go first.
            tokio::task::yield_now().await;
        }
        self.finish(plan, room)
    }

    fn announce(&self, step: &Step) -> usize {
        let mut state = held(&self.state);
        state.tallies.push(Tally {
            name: step.name.clone(),
            ..Tally::default()
        });
        state.tallies.len() - 1
    }

    /// Runs one step and keeps what it gave, also when it stopped half way.
    async fn step(&self, step: &Step, at: usize) -> Result<(), String> {
        let wrong = |error: PlanError| format!("step `{}`: {error}", step.name);
        if let Some(id) = &step.result {
            return self.start_from(step, at, id).await;
        }
        let Some(each) = &step.each else {
            self.count(at, 1)
                .map_err(|e| format!("step `{}`: {e}", step.name))?;
            let input = held(&self.state)
                .eval(|eval| step.input.fill(eval))
                .map_err(wrong)?;
            return match self.call(step, at, input).await {
                Ok(value) => self.keep(step, value),
                Err(Failure::Refused(why) | Failure::Failed(why)) => {
                    Err(format!("step `{}` failed: {why}", step.name))
                }
            };
        };
        let items = held(&self.state)
            .eval(|eval| each.items(eval))
            .map_err(wrong)?;
        self.count(at, items.len())
            .map_err(|e| format!("step `{}`: {e}", step.name))?;
        // All the inputs before the first call: a hole in the last item is found first.
        let mut inputs = Vec::with_capacity(items.len());
        for (index, item) in items.iter().enumerate() {
            let input = held(&self.state)
                .eval_of(item, index, |eval| step.input.fill(eval))
                .map_err(|e| format!("step `{}`, item {index}: {e}", step.name))?;
            inputs.push(input);
        }
        let mut stopped = None;
        let mut results = Vec::with_capacity(inputs.len());
        if step.read_only {
            let mut calls = stream::iter(inputs)
                .map(|input| self.call(step, at, input))
                .buffered(self.limits.at_once.max(1));
            while let Some(result) = calls.next().await {
                match result {
                    Ok(value) => results.push(value),
                    Err(Failure::Failed(why)) => results.push(error_value(&why)),
                    Err(Failure::Refused(why)) => {
                        stopped = Some(why);
                        break;
                    }
                }
            }
        } else {
            for input in inputs {
                match self.call(step, at, input).await {
                    Ok(value) => results.push(value),
                    Err(Failure::Failed(why) | Failure::Refused(why)) => {
                        stopped = Some(why);
                        break;
                    }
                }
            }
        }
        let made = results.len();
        let list = held(&self.state).meter.list(results).map_err(wrong)?;
        self.keep(step, list)?;
        match stopped {
            None => Ok(()),
            Some(why) => Err(format!(
                "step `{}` failed at item {made} of {}: {why}",
                step.name,
                items.len()
            )),
        }
    }

    /// Takes in a result the run already has: nothing is called, and no call is counted.
    async fn start_from(&self, step: &Step, at: usize, id: &str) -> Result<(), String> {
        let place = self.gate.acquire().await;
        let why = match self.calls.result(id).await {
            Ok(Some(text)) if text.len() <= TEXT_BYTES => {
                let value = {
                    let mut state = held(&self.state);
                    state.tallies[at].total = 1;
                    state.tallies[at].worked = 1;
                    state.take(&text)
                };
                let value = value.map_err(|e| format!("step `{}`: {e}", step.name))?;
                return self.keep(step, value);
            }
            Ok(Some(_)) => format!("result {id} is over the 1 MiB a plan holds of one result"),
            Ok(None) => format!("there is no result {id} in this conversation to start from"),
            Err(CallError::Failed(why) | CallError::Refused(why)) => why,
        };
        drop(place);
        Err(format!("step `{}`: {why}", step.name))
    }

    /// Takes `more` calls of the plan's and the run's, all or none.
    fn count(&self, at: usize, more: usize) -> Result<(), String> {
        let mut state = held(&self.state);
        if state.calls + more > self.limits.calls {
            return Err(format!(
                "it would make {more} calls and {} are left of the {} a plan may make; go over \
                 fewer items, with .slice, and the rest in another plan",
                self.limits.calls - state.calls,
                self.limits.calls
            ));
        }
        if more > held(self.kept).calls_left() as usize {
            return Err("the plans of this run have made all the calls they may".to_owned());
        }
        state.calls += more;
        state.tallies[at].total = more;
        Ok(())
    }

    async fn call(&self, step: &Step, at: usize, input: Value) -> Result<Val, Failure> {
        let Ok(_place) = self.gate.acquire().await else {
            return Err(Failure::Refused("the plan ended".to_owned()));
        };
        {
            // Asked again where it is spent: plans that run side by side share the run's calls.
            let mut kept = held(self.kept);
            if kept.calls_left() == 0 {
                return Err(Failure::Refused(
                    "the plans of this run have made all the calls they may".to_owned(),
                ));
            }
            kept.called();
        }
        held(&self.state).tallies[at].open_write = !step.read_only;
        let result = self.calls.call(&step.tool, input).await;
        let mut state = held(&self.state);
        state.tallies[at].open_write = false;
        let failure = match result {
            Ok(text) if text.len() > TEXT_BYTES && step.read_only => Failure::Failed(format!(
                "it returned {} bytes, over the 1 MiB a plan holds of one result: ask for a page \
                 or a part of it",
                text.len()
            )),
            Ok(text) => {
                let text = report::start(&text, TEXT_BYTES);
                state.tallies[at].worked += 1;
                return state
                    .take(text)
                    .map_err(|e| Failure::Refused(e.to_string()));
            }
            Err(CallError::Failed(why)) => Failure::Failed(format!(
                "{}\n{}",
                report::words(&why),
                self.calls.signature(&step.tool)
            )),
            Err(CallError::Refused(why)) => return Err(Failure::Refused(why)),
        };
        let tally = &mut state.tallies[at];
        tally.failed += 1;
        if let Failure::Failed(why) = &failure {
            tally.first_failure.get_or_insert_with(|| why.clone());
        }
        Err(failure)
    }

    fn keep(&self, step: &Step, value: Val) -> Result<(), String> {
        held(self.kept)
            .put(&step.name, value.clone())
            .map_err(|e| format!("step `{}`: {e}", step.name))?;
        held(&self.state)
            .names
            .insert(Arc::from(step.name.as_str()), value);
        Ok(())
    }

    fn finish(&self, plan: &Plan, room: usize) -> Result<String, String> {
        let mut state = held(&self.state);
        let failures = report::failures(&state.tallies);
        let Some(output) = &plan.output else {
            let shown: Vec<String> = plan
                .steps
                .iter()
                .filter_map(|step| {
                    let value = state.names.get(step.name.as_str())?;
                    Some(report::kept(&step.name, value))
                })
                .collect();
            let shown = shown.join("\n");
            let shown = report::start(&shown, room.saturating_sub(failures.len()));
            return Ok(format!("{shown}{failures}"));
        };
        let value = state
            .eval(|eval| output.value(eval))
            .map_err(|e| format!("`output`: {e}"))?;
        // The failures are told whatever the output leaves out.
        match report::output(&value, room.saturating_sub(failures.len())) {
            Ok(text) => Ok(format!("{text}{failures}")),
            Err(text) => {
                let text = match held(self.kept).put("output", value) {
                    Ok(()) => text,
                    Err(error) => format!("`output`: {error}"),
                };
                let text = report::start(&text, room.saturating_sub(failures.len()));
                Ok(format!("{text}{failures}"))
            }
        }
    }
}

enum Failure {
    Failed(String),
    Refused(String),
}

/// What a call that failed leaves in its place, so results still answer items one to one.
fn error_value(why: &str) -> Val {
    let first = why.lines().next().unwrap_or_default();
    let map = BTreeMap::from([(Arc::from("error"), Val::text(report::start(first, 300)))]);
    Val::Map(Arc::new(super::value::Map::new(map)))
}
