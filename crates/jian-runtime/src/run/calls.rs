//! The tool calls of one step: running each, cutting what it returned to its room, and parking
//! the run on one that cannot answer yet.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use jian_core::MessagePart;
use jian_llm::{Part, Role, ToolCall};
use jian_skills::RunSkills;
use jian_store::{Run, RunOrigin, RunState, StoreError};
use serde_json::{Value, json};

use super::step::{Answered, Step};
use super::{Activity, Outcome, RunEvent, Runner};
use crate::catalog::FIND;
use crate::guard::{
    GuardState, Guarded, LETS_IN_WHY, MAX_REFUSALS, lets_someone_in, refusal, ruled_out,
    shows_credentials,
};
use crate::in_run::{Session, forget_screens, push, summary_from};
use crate::results::{SAME, SHOWN, WORTH_A_LINE, fit, result_room, step_room};
use crate::tool::{Tool, ToolEnv};
use crate::tools::SKILL;
use crate::tools::objective_tools::is_objective_tool;
use crate::tools::plan_tools::USE_TOOLS;
use crate::tools::result_tools::{IMAGE_BELOW, READ_RESULT};
use crate::tools::subagent_tools::{SPAWN, queue_resume};
use crate::tools::summary_tools::SUMMARIZE;

/// What running one tool call came to.
pub(super) enum Exec {
    /// It ran, or was not allowed to: `(text, is_error)`.
    Result(String, bool),
    /// It was answered by loading tools, with what it says and which.
    Loaded(String, Vec<String>),
    /// The call cannot answer yet: the run parks on it until the job that goes on (queued by
    /// whatever ends the wait) finds it can.
    Park,
}

/// How long it has been since `began`, in milliseconds.
pub(super) fn millis(began: Instant) -> u64 {
    u64::try_from(began.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// What became of a call of a tool the run has.
pub(super) enum Checked {
    /// It was made: what the tool answered, `Ok(None)` when it cannot answer yet.
    Ran(Result<Option<String>, String>),
    /// It was not, for this reason, which the model reads.
    Refused(String),
}

/// What a call came to, as the model is told.
pub(super) fn said(tool: &dyn Tool, checked: Checked, session: &Session) -> Exec {
    match checked {
        Checked::Refused(why) => Exec::Result(why, true),
        Checked::Ran(Ok(Some(text)))
            if tool.name() == SKILL && !text.is_empty() && session.shows(&text) =>
        {
            Exec::Result(SHOWN.to_owned(), false)
        }
        Checked::Ran(Ok(Some(text))) => Exec::Result(text, false),
        Checked::Ran(Ok(None)) => Exec::Park,
        Checked::Ran(Err(text)) => Exec::Result(text, true),
    }
}

/// Never held across an await: a plan makes several calls at once.
fn held(guard: &Mutex<GuardState>) -> MutexGuard<'_, GuardState> {
    guard.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Runner<'_> {
    /// Runs the calls of `step` that have no result yet, in order, then writes the results to
    /// the thread. `Some` is how the run ends here: it waits on a call, or it cannot go on.
    pub(super) async fn answer_calls(
        &self,
        run: &Run,
        step: &mut Step,
        skills: &RunSkills,
        session: &mut Session,
    ) -> Result<Option<Outcome>, StoreError> {
        let room = result_room(self.model.context_window);
        while step.results.len() < step.calls.len() {
            let at = step.results.len();
            let (_, doing) = session.catalog().apart(&step.calls[at]);
            if let Some(doing) = doing {
                let doing = Activity::Doing(doing);
                self.events.emit(RunEvent::Activity(doing)).await;
            }
            let done = if step.too_big[at] {
                let text = "the call's input is over 64 KiB".to_owned();
                vec![(Exec::Result(text, true), None)]
            } else {
                match self.together(step, at, session) {
                    0 | 1 => {
                        let (call, _) = session.catalog().apart(&step.calls[at]);
                        let began = Instant::now();
                        // Gone on with after a wait, it would count from here and not from its start.
                        let resumed = run.resume.is_some() && step.parts.is_empty();
                        let exec = self.execute(run, &call, step, skills, session).await?;
                        vec![(exec, (!resumed).then(|| millis(began)))]
                    }
                    many => {
                        self.side_by_side(run, step, at..at + many, skills, session)
                            .await?
                    }
                }
            };
            for (exec, ms) in done {
                let (call, _) = session.catalog().apart(&step.calls[step.results.len()]);
                let (text, is_error, loads) = match exec {
                    Exec::Result(text, is_error) => (text, is_error, Vec::new()),
                    Exec::Loaded(text, names) => (text, false, names),
                    Exec::Park => return self.pause(run, step, &call.id).await,
                };
                // A failure is told whole every time, and so is what follows it. What loads tools is
                // never the same as before: it is where the model reads them.
                let same =
                    call.name != FIND && session.repeats(&call, if is_error { "" } else { &text });
                let text = if same && !is_error && loads.is_empty() && text.len() >= WORTH_A_LINE {
                    SAME.to_owned()
                } else {
                    text
                };
                let kept = if text.len() > room {
                    self.keep(run, &call.name, &text).await
                } else {
                    None
                };
                step.results.push(Answered {
                    id: call.id,
                    text: fit(&text, room, kept),
                    is_error,
                    full: text,
                    kept,
                    loads,
                    ms,
                });
            }
        }
        if step.calls.is_empty() {
            return Ok(None);
        }
        let sizes: Vec<usize> = step.results.iter().map(|r| r.text.len()).collect();
        let most = step_room(&sizes, self.model.context_window);
        for (r, call) in step.results.iter_mut().zip(&step.calls) {
            // What loads tools is short, and says which.
            if r.text.len() <= most || !r.loads.is_empty() {
                continue;
            }
            if r.kept.is_none() {
                r.kept = self.keep(run, &call.name, &r.full).await;
            }
            r.text = fit(&r.full, most, r.kept);
        }
        let mut stored = Vec::new();
        let mut results = Vec::new();
        for r in &step.results {
            stored.push(MessagePart::ToolResult {
                id: r.id.clone(),
                text: r.text.clone(),
                is_error: r.is_error,
                ms: r.ms,
            });
            results.push(Part::ToolResult {
                id: r.id.clone(),
                text: r.text.clone(),
                is_error: r.is_error,
            });
        }
        // An image that was asked for again comes after what the calls returned: no result holds one.
        for (call, r) in step.calls.iter().zip(&step.results) {
            if call.name == READ_RESULT && !r.is_error && r.text.starts_with(IMAGE_BELOW) {
                let id = call.input["id"].as_str().unwrap_or_default().trim();
                results.push(self.image(run, id).await?);
            }
        }
        results.extend(self.machine.take_seen());
        push(&mut session.conversation, Role::User, results);
        forget_screens(&mut session.conversation);
        Ok(match self.post(run, step.index, "r", stored).await? {
            Ok(_) if held(&session.guard).refusals >= MAX_REFUSALS => Some(Outcome::Failed(
                format!("the guard rail refused {MAX_REFUSALS} actions of this run"),
            )),
            // Unless someone wrote meanwhile: it reads that before it waits for anyone.
            Ok(_) if step.asked() && self.read_new(run, session).await? == 0 => {
                Some(Outcome::Asked)
            }
            Ok(_) => None,
            Err(why) => Some(Outcome::Failed(why)),
        })
    }

    /// Keeps a result the model is not given whole, so the run reads the rest of it instead of
    /// doing again what it did. One that cannot be kept, or that the run has no tool to read,
    /// is cut all the same.
    async fn keep(&self, run: &Run, tool: &str, text: &str) -> Option<i64> {
        if tool == READ_RESULT || self.tools.get(READ_RESULT).is_none() {
            return None;
        }
        match self.db.keep_result(self.ctx, &run.thread, tool, text).await {
            Ok(id) => Some(id),
            Err(error) => {
                tracing::warn!(%error, "a tool's result could not be kept whole");
                None
            }
        }
    }

    /// Parks the run on the call `call_id`: writes down where it stands, tells the thread, and
    /// lets the worker go. The call waits on a subagent: its report queues the job that goes
    /// on, unless it already ended before the run was parked, which is checked here, after
    /// parking, so one side or the other always sees the other.
    async fn pause(
        &self,
        run: &Run,
        step: &Step,
        call_id: &str,
    ) -> Result<Option<Outcome>, StoreError> {
        if !self
            .db
            .pause_run(self.ctx, &run.id, &step.to_resume(call_id))
            .await?
        {
            // Not running any more: a stop got there first.
            return Ok(Some(Outcome::Stopped));
        }
        self.events.emit(RunEvent::State(RunState::Waiting)).await;
        if self.db.subagent_ended(self.ctx, &run.id, call_id).await? {
            queue_resume(self.db, self.ctx, &run.id, call_id, "child").await?;
        }
        Ok(Some(Outcome::Waiting))
    }

    /// Runs one tool call. No call waits for a person: the agent is a bot, and a tool either
    /// runs or is refused for a reason the model reads. `step` is the one that made the call.
    async fn execute(
        &self,
        run: &Run,
        call: &ToolCall,
        step: &Step,
        skills: &RunSkills,
        session: &mut Session,
    ) -> Result<Exec, StoreError> {
        if let Some(answer) = self.loaded_for(run, call, step, session).await? {
            return Ok(answer);
        }
        if call.name == SUMMARIZE && self.tools.get(SUMMARIZE).is_some() {
            self.db.record_run_call(self.ctx, &run.id).await?;
            return Ok(
                if session.want_summary(summary_from(self.model.context_window)) {
                    Exec::Result("It is summarized before your next step.".to_owned(), false)
                } else {
                    Exec::Result(
                        "There is room left: you are told when there is not.".to_owned(),
                        true,
                    )
                },
            );
        }
        if call.name == USE_TOOLS && session.catalog().plans() {
            return self.plan(run, call, step, skills, session).await;
        }
        let Some(tool) = self.tools.get(&call.name) else {
            return Ok(Exec::Result(
                format!("there is no tool called `{}`", call.name),
                true,
            ));
        };
        let checked = self
            .checked(run, tool.as_ref(), call, skills, &session.guard)
            .await?;
        self.used(run, tool.name(), step, session).await?;
        Ok(said(tool.as_ref(), checked, session))
    }

    /// Records the call of a tool that was loaded: it stays loaded through the next summary.
    pub(super) async fn used(
        &self,
        run: &Run,
        tool: &str,
        step: &Step,
        session: &Session,
    ) -> Result<(), StoreError> {
        if !session.catalog().hides(tool) {
            return Ok(());
        }
        self.db
            .use_tool_load(self.ctx, &run.thread, &run.agent, tool, step.first_seq)
            .await
    }

    /// Answers a call that looks for tools, or of one that is not loaded: that is not run, as its
    /// arguments were written without its schema, and is loaded instead. `None` for any other.
    async fn loaded_for(
        &self,
        run: &Run,
        call: &ToolCall,
        step: &Step,
        session: &mut Session,
    ) -> Result<Option<Exec>, StoreError> {
        let loaded = session.loaded();
        let found = if call.name == FIND && !session.deferred().is_empty() {
            session.catalog().find(&call.input, &loaded)
        } else if session.catalog().hides(&call.name) && !session.had(&call.name, &step.calls) {
            let named = json!({ "queries": [call.name] });
            session.catalog().find(&named, &loaded).map(|mut found| {
                found
                    .text
                    .push_str(" It was not run: call it again, now that you have what it takes.");
                found
            })
        } else {
            return Ok(None);
        };
        self.db.record_run_call(self.ctx, &run.id).await?;
        let found = match found {
            Ok(found) => found,
            Err(why) => return Ok(Some(Exec::Result(why, true))),
        };
        let names: Vec<&str> = found.load.iter().map(String::as_str).collect();
        self.db
            .add_tool_loads(self.ctx, &run.thread, &run.agent, step.first_seq, &names)
            .await?;
        session.loaded_by(&call.id, &found.load);
        Ok(Some(Exec::Loaded(found.text, found.load)))
    }

    /// Makes a call of a tool the run has, through everything every call goes through, whoever
    /// makes it: the guard rail, the month's machine minutes, the run's count of calls, and what
    /// the listener is told.
    pub(super) async fn checked(
        &self,
        run: &Run,
        tool: &dyn Tool,
        call: &ToolCall,
        skills: &RunSkills,
        guard: &Mutex<GuardState>,
    ) -> Result<Checked, StoreError> {
        if let Some(why) = self.refused(run, tool, &call.input, guard).await? {
            return Ok(Checked::Refused(why));
        }
        let checked = self.made(run, tool, call, skills).await?;
        if tool.needs_machine() {
            self.machine_used(run).await?;
        }
        Ok(checked)
    }

    /// Records how long the run's machine has been awake.
    pub(super) async fn machine_used(&self, run: &Run) -> Result<(), StoreError> {
        match self.machine.machine_ms() {
            Some(ms) => self.db.record_run_machine(self.ctx, &run.id, ms).await,
            None => Ok(()),
        }
    }

    /// Why a call is not made, as the model reads it.
    pub(super) async fn refused(
        &self,
        run: &Run,
        tool: &dyn Tool,
        input: &Value,
        guard: &Mutex<GuardState>,
    ) -> Result<Option<String>, StoreError> {
        // Before a machine is woken for it, and again when a call the run waited on is gone on
        // with: what was allowed then is only remembered while the run lasts.
        let refused = {
            let mut guard = held(guard);
            let why = Self::guarded(run, tool, input, &mut guard);
            guard.refusals += u32::from(why.is_some());
            why
        };
        if let Some(why) = refused {
            tracing::info!(run = %run.id, tool = tool.name(), %why, "the guard rail refused an action");
            return Ok(Some(refusal(&why)));
        }
        self.machine_refusal(run, tool.needs_machine()).await
    }

    /// Makes a call nothing refuses.
    pub(super) async fn made(
        &self,
        run: &Run,
        tool: &dyn Tool,
        call: &ToolCall,
        skills: &RunSkills,
    ) -> Result<Checked, StoreError> {
        let env = ToolEnv {
            db: self.db,
            ctx: self.ctx,
            agent: &run.agent,
            thread: &run.thread,
            run: &run.id,
            call_id: &call.id,
            skills,
            machine: self.machine,
            events: self.events,
            room: result_room(self.model.context_window),
            now_ms: (self.now)(),
            zone: &self.config.time_zone,
        };
        let result = tool.settle(&call.input, &env).await;
        self.db.record_run_call(self.ctx, &run.id).await?;
        if is_objective_tool(tool.name())
            && let Some(objective) = self.db.objective(self.ctx, &run.thread, &run.agent).await?
        {
            self.events.emit(RunEvent::Objective(objective)).await;
        }
        if tool.name() == SPAWN
            && let Some(sub) = self
                .db
                .subagent_by_call(self.ctx, &run.id, &call.id)
                .await?
        {
            self.events.emit(RunEvent::Subagent(sub)).await;
        }
        Ok(Checked::Ran(result))
    }

    /// Why the guard rail refuses a call, if it does.
    fn guarded(
        run: &Run,
        tool: &dyn Tool,
        input: &Value,
        guard: &mut GuardState,
    ) -> Option<String> {
        let kind = tool.guarded();
        match kind {
            Guarded::No => None,
            Guarded::Read => shows_credentials(input).then(|| "it shows credentials".to_owned()),
            Guarded::Write => {
                guard.wrote(input);
                lets_someone_in(input).then(|| LETS_IN_WHY.to_owned())
            }
            Guarded::Command | Guarded::Service => {
                // A person's words, a schedule they made, or the objective and the brief that
                // follow from them. An event or a stranger is nobody asking.
                let asked = !matches!(run.origin, RunOrigin::Wake | RunOrigin::Stranger);
                let reading = guard.reading(kind, input);
                ruled_out(kind, input, &reading, asked).map(str::to_owned)
            }
        }
    }

    /// Why a tool that needs a machine may not run: the month's machine minutes are used up and
    /// the run works on the gateway's own machine (a connected one costs nothing). A call
    /// already running is never cut; this stops the next one, before any machine opens.
    async fn machine_refusal(
        &self,
        run: &Run,
        needs_machine: bool,
    ) -> Result<Option<String>, StoreError> {
        if !needs_machine || !self.machine.counted().await {
            return Ok(None);
        }
        let live = self.machine.machine_ms().map(|ms| (run.id.as_str(), ms));
        match self
            .db
            .check_machine_quota(self.ctx, (self.now)(), live)
            .await
        {
            Ok(()) => Ok(None),
            Err(StoreError::QuotaExceeded(_)) => Ok(Some(
                "machine minutes used up this month, so the gateway's machine was not woken and \
                 this tool was not run. Tools that need no machine still work, and so does a \
                 machine connected through Jian Remote."
                    .to_owned(),
            )),
            Err(other) => Err(other),
        }
    }
}
