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

mod calls;
mod files;
mod history;
mod loads;
mod plans;
mod step;
mod stream;
mod together;

use futures_util::future::BoxFuture;
use jian_core::{MAX_TOOL_INPUT_BYTES, MessagePart, MessageParts, ModelPrice, ProviderKind};
use jian_llm::{
    Cache, CacheHold, Effort, OnDemand, Params, Part, Provider, Request, Role, StopReason,
    TextBlock,
};
use jian_skills::{Catalog, RunSkills};
use jian_store::{
    Database, Message, Objective, ObjectiveState, Run, RunOrigin, RunState, StoreError, Subagent,
    TenantCtx, UsageOf,
};

use crate::artifact_tools::ArtifactEvent;
use crate::catalog::ToolCatalog;
use crate::compact::{CLAIM_TTL_MS, THREAD_COMPACT_KIND};
use crate::context::{StoreHistory, build_context};
use crate::in_run::{CHECKPOINT_TASK, Session, compact_point, push, summary_from};
#[cfg(feature = "machines")]
use crate::machine_tools::USE_MACHINE;
use crate::prompt::{Audience, system_blocks, turn_context};
use crate::recall::memories_for_turn;
use crate::summary_tools::SUMMARIZE;
use crate::tool::{MachineSlot, Tools};
use crate::words::{words_room, words_text};
use history::{lasting, mark_history, newest_turn, push_history, push_row};
use loads::{Replay, kept};
use step::Step;
use stream::{Asked, StepOut};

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
    /// The run is parked on a call that has no answer yet, a subagent's report ([`Run::state`]
    /// is `waiting`). Nothing holds it: the answer queues the job that goes on, and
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

/// The most tokens a summary of the conversation may take.
const SUMMARY_TOKENS: u32 = 32_000;
/// What the model is told when its answer was cut at the most it may write.
const GO_ON: &str = "Your answer was cut at the most you may write at once. Go on from exactly \
     where it stopped, without repeating any of it.";
/// What it is told once, when it may have the conversation summarized.
const NEARLY_FULL: &str = "This conversation is nearly full. Go on, and call `summarize` at the \
     next point where nothing is half done. A little further on it is done for you, wherever you \
     are.";
/// What it is told when the run may take no more steps.
const CLOSE: &str = "You have used every step this run may take. Call no tool. Say what was done, \
     what is left, and what the next step is.";

impl Runner<'_> {
    /// Runs `run`, which must be `running`: from the start, or, when it was paused on a call
    /// that has its answer now, from the call it waited on. Errors are the store's; a
    /// provider that fails or a quota that is spent end the run as [`Outcome::Failed`], with
    /// words for the person.
    pub async fn run(&self, run: &Run) -> Result<Outcome, StoreError> {
        let mut pending = match run.resume.as_deref() {
            Some(text) => match Step::from_resume(text) {
                Some(step) => Some(step),
                None => {
                    return Ok(Outcome::Failed(
                        "the run's paused state is unreadable".into(),
                    ));
                }
            },
            None => None,
        };
        let agent = self
            .db
            .agent(self.ctx, &run.agent)
            .await?
            .ok_or(StoreError::Vanished)?;
        // A stranger's run is given nothing of the workspace: no skill, no project, and not the
        // agent's instructions (they can hold what its owner keeps private).
        let stranger = run.origin == RunOrigin::Stranger;
        let skills = if stranger {
            RunSkills::default()
        } else {
            self.catalog
                .skills_for_run(self.db, self.ctx, &run.agent, &self.tools.names())
                .await?
        };
        let project = if stranger {
            None
        } else {
            self.db.project_context(self.ctx, &run.thread).await?
        };
        let budget = self.point();
        let mut context = build_context(
            &StoreHistory {
                db: self.db,
                ctx: self.ctx,
            },
            &run.thread,
            budget,
        )
        .await?;
        // Only a run that has the tools to end an objective is told about it.
        let objective = if self.tools.get("complete_objective").is_some() {
            self.db
                .objective(self.ctx, &run.thread, &run.agent)
                .await?
                .filter(|o| o.state == ObjectiveState::Open)
        } else {
            None
        };

        // A stranger's run has nothing to load, and is told nothing of what the agent has.
        let loads = if stranger {
            Vec::new()
        } else {
            self.db
                .tool_loads(self.ctx, &run.thread, &run.agent)
                .await?
        };
        let catalog = ToolCatalog::new(self.tools, !loads.is_empty());
        let system = system_blocks(
            &agent,
            Audience {
                stranger,
                carrier: jian_llm::capabilities(self.model.kind).carrier_program,
            },
            self.tools,
            catalog.any_tells(),
            project.as_ref(),
            &skills,
            context.summary.as_deref(),
        );
        let mut loads = kept(loads, &catalog);
        let more = catalog.line();
        let mut session = Session::new(system, context.summary.is_some(), catalog);
        session.seen = context
            .messages
            .last()
            .map_or(run.seen_seq, |row| row.seq)
            .max(run.seen_seq);
        if let Some(step) = &pending {
            // The paused step is put back structured below; its text row, and whatever came
            // after, is read again from `seen`.
            context.messages.retain(|row| row.seq < step.first_seq);
            session.seen = step.first_seq - 1;
            // What the step itself loaded comes back with its own results.
            loads.retain(|load| load.seq < step.first_seq);
            for answered in &step.results {
                session.loaded_by(&answered.id, &answered.loads);
            }
        }
        let me = run.agent.as_str();
        let newest = newest_turn(&context.messages, me);
        session.turn_from = context
            .messages
            .get(newest)
            .map_or(run.trigger_seq, |row| row.seq);
        let history = &context.messages[..newest];
        let lasting = lasting(history);
        let replay = Replay::of(history, &loads);
        replay.open(&mut session);
        if context.summary.is_some() {
            session.words = self.peoples_words(run, context.summarized_to + 1).await?;
            session.tell_words();
        }
        push_history(&mut session, history, 0..lasting, me, &replay);
        // Everything up to here is the same on the next turn, which reads it from the cache.
        mark_history(&mut session.conversation);
        push_history(&mut session, history, lasting..newest, me, &replay);
        // What is worth remembering for what was just said. With the turn, not in the prompt: it
        // is another each time.
        let mut said: Vec<&str> = context
            .messages
            .iter()
            .filter(|row| row.seq >= run.trigger_seq && row.agent.as_deref() != Some(me))
            .map(|row| row.text.as_str())
            .collect();
        if let Some(o) = objective
            .as_ref()
            .filter(|_| run.origin == RunOrigin::Continue)
        {
            said.push(&o.text);
        }
        let memories = if self.tools.get("recall").is_some() {
            let window = self.model.context_window;
            memories_for_turn(self.db, self.ctx, run, &said, window, (self.now)()).await?
        } else {
            None
        };
        let coming = context.messages[newest..].iter().map(|row| row.text.len());
        let full = session.fullness(coming.sum(), self.point());
        #[cfg(feature = "machines")]
        let places = self.places().await;
        #[cfg(not(feature = "machines"))]
        let places = None;
        session.open(turn_context(
            run,
            objective.as_ref(),
            more.as_deref(),
            [memories, full, places],
            (self.now)(),
            &self.config.time_zone,
        ));
        for row in &context.messages[newest..] {
            session.asked(&row.text);
            push_row(&mut session.conversation, row, me);
            self.show_files(run, row, &mut session).await;
        }
        if run.origin == RunOrigin::Continue
            && let Some(objective) = &objective
        {
            // The thread ends on the agent's own words and nobody has written since: say why it
            // is called again. This line is not stored in the thread.
            let line = format!("Keep working on your objective: {}", objective.text);
            session.asked(&line);
            push(
                &mut session.conversation,
                Role::User,
                vec![Part::Text(TextBlock::new(line))],
            );
        }
        if let Some(step) = &pending {
            push(
                &mut session.conversation,
                Role::Assistant,
                step.assistant_parts(),
            );
        }

        let first = pending.as_ref().map_or(0, |step| step.index);
        for index in first..self.config.max_steps {
            let mut step = match pending.take() {
                Some(step) => step,
                None => match self.ask_model(run, index, &mut session).await? {
                    Ok(step) => step,
                    Err(outcome) => return Ok(outcome),
                },
            };
            if let Some(outcome) = self
                .answer_calls(run, &mut step, &skills, &mut session)
                .await?
            {
                return Ok(outcome);
            }
            if step.cut && step.calls.is_empty() {
                session.note(GO_ON);
            }
        }
        self.close(run, &mut session).await
    }

    /// The last words of a run that used all its steps: what it did is not thrown away.
    async fn close(&self, run: &Run, session: &mut Session) -> Result<Outcome, StoreError> {
        session.note(CLOSE);
        if let Some(why) = self.over_quota().await? {
            return Ok(Outcome::Failed(why));
        }
        let asked = self
            .ask(run, &self.request(run, session), true, RUN_KIND)
            .await?;
        if asked.failed.is_none() && !asked.out.text.trim().is_empty() {
            let said = vec![MessagePart::Text(asked.out.text)];
            return Ok(
                match self.post(run, self.config.max_steps, "a", said).await? {
                    Ok(_) => Outcome::Done,
                    Err(why) => Outcome::Failed(why),
                },
            );
        }
        Ok(Outcome::Failed(format!(
            "the run hit its limit of {} steps",
            self.config.max_steps
        )))
    }

    /// The most tokens the model may write in one step.
    fn output(&self) -> u32 {
        self.config.max_output_tokens.min(self.model.max_output)
    }

    /// The size at which the conversation is summarized.
    fn point(&self) -> u64 {
        self.model.point()
    }

    /// The request of the next step.
    fn request(&self, run: &Run, session: &Session) -> Request {
        Request {
            model: self.model.model.to_owned(),
            system: session.system(),
            messages: session.conversation.clone(),
            tools: session.specs().to_vec(),
            params: Params {
                max_tokens: session.answer_room(self.model.context_window, self.output()),
                effort: self.model.effort,
                fast: self.model.fast && !session.slow,
                cache: Some(Cache {
                    // A subagent's steps follow one another; a person goes away and comes back.
                    hold: if run.origin == RunOrigin::Subagent {
                        CacheHold::FiveMinutes
                    } else {
                        CacheHold::Hour
                    },
                    key: run.thread.to_string(),
                }),
                on_demand: OnDemand {
                    deferred: session.deferred().to_vec(),
                    loads: session.loads.clone(),
                },
                plain: session.plain,
                ..Params::default()
            },
        }
    }

    /// Why no more tokens may be spent, if so.
    async fn over_quota(&self) -> Result<Option<String>, StoreError> {
        match self.db.check_token_quota(self.ctx, (self.now)()).await {
            Ok(()) => Ok(None),
            Err(StoreError::QuotaExceeded(what)) => Ok(Some(format!("over the {what} limit"))),
            Err(other) => Err(other),
        }
    }

    /// Writes down what one call of the run's model used, and what that cost where it is known.
    async fn record(&self, run: &Run, out: &StepOut, what: &str) -> Result<u64, StoreError> {
        let usage = out.usage;
        let spent = usage.input + usage.output + usage.cache_read + usage.cache_write;
        if spent > 0 {
            let of = UsageOf {
                source: Some(what),
                thread: Some(&run.thread),
                agent: Some(&run.agent),
                run: Some(&run.id),
                context_limit: Some(self.point()),
                price: self.model.price.as_ref(),
                cache_write_hour: out.hour,
            };
            self.db
                .record_usage_of(self.ctx, self.model.kind, self.model.model, usage, &of)
                .await?;
        }
        Ok(spent)
    }

    /// What people wrote before `before_seq`, as far as there is room for it. Someone the agent
    /// does not know is told nothing of it.
    async fn peoples_words(
        &self,
        run: &Run,
        before_seq: i64,
    ) -> Result<Option<String>, StoreError> {
        if run.origin == RunOrigin::Stranger {
            return Ok(None);
        }
        let room = words_room(self.point());
        let words = self
            .db
            .people_words(self.ctx, &run.thread, before_seq, room)
            .await?;
        Ok(words_text(&words))
    }

    #[cfg(feature = "machines")]
    /// Where the run may work, for a run that can move and has somewhere else to go.
    async fn places(&self) -> Option<String> {
        self.tools.get(USE_MACHINE)?;
        let places = self.machine.places().await;
        if places.len() < 2 {
            return None;
        }
        let names: Vec<String> = places
            .iter()
            .map(|place| {
                let os = place
                    .os
                    .as_deref()
                    .map_or(String::new(), |os| format!(", {os}"));
                let current = if place.current {
                    ", where you work now"
                } else {
                    ""
                };
                format!("`{}` ({}{os}{current})", place.id, place.name)
            })
            .collect();
        Some(format!("Machines you can work on: {}.", names.join(", ")))
    }

    /// Turns the conversation into a summary and goes on from it. It is asked for with the
    /// conversation's own request, so all of that is read from the cache. A summary that fails
    /// costs the run nothing but the try: it goes on as it was.
    async fn summarize(&self, run: &Run, session: &mut Session) -> Result<(), StoreError> {
        let now = (self.now)();
        if !self
            .db
            .claim_compaction(self.ctx, &run.thread, CLAIM_TTL_MS, now)
            .await?
        {
            // Another agent of the thread is at it: its summary is not this run's to wait for.
            session.failed();
            return Ok(());
        }
        self.events
            .emit(RunEvent::Activity(Activity::Summarizing))
            .await;
        let mut request = self.request(run, session);
        push(
            &mut request.messages,
            Role::User,
            vec![Part::Text(TextBlock::new(CHECKPOINT_TASK))],
        );
        let most = self.output().min(SUMMARY_TOKENS);
        request.params.max_tokens = session.answer_room(self.model.context_window, most);
        let Asked {
            out,
            failed,
            plain,
            slow,
            ..
        } = self.ask(run, &request, false, THREAD_COMPACT_KIND).await?;
        session.plain |= plain;
        session.slow |= slow;
        let summary = out.text.trim();
        // Cut short or turned into a call, it is not a record to go on from.
        if failed.is_none() && out.stop == StopReason::EndTurn && !summary.is_empty() {
            self.db
                .save_checkpoint(self.ctx, &run.thread, session.seen, summary)
                .await?;
            let loads = self
                .db
                .tool_loads(self.ctx, &run.thread, &run.agent)
                .await?;
            let loads = kept(loads, session.catalog());
            let names: Vec<String> = loads.into_iter().map(|load| load.name).collect();
            session.words = self.peoples_words(run, session.turn_from).await?;
            session.restart(summary, &names);
            self.events
                .emit(RunEvent::Activity(Activity::Summarized))
                .await;
        } else {
            session.failed();
            self.events
                .emit(RunEvent::Activity(Activity::NotSummarized))
                .await;
        }
        self.db.release_compaction(self.ctx, &run.thread).await
    }

    /// One model call and what it wrote to the thread. `Err` is how the run ends instead of
    /// going on to tools: the model answered without any, or it could not be asked.
    async fn ask_model(
        &self,
        run: &Run,
        index: u32,
        session: &mut Session,
    ) -> Result<Result<Step, Outcome>, StoreError> {
        self.read_new(run, session).await?;
        if let Some(why) = self.over_quota().await? {
            return Ok(Err(Outcome::Failed(why)));
        }
        let window = self.model.context_window;
        // What an answer needs at least: the rest of its room shrinks as the conversation fills.
        let output = self.output().min(window / 10);
        if session.is_full(self.point()) {
            self.summarize(run, session).await?;
        } else if self.tools.get(SUMMARIZE).is_some() && session.nearly_full(summary_from(window)) {
            session.note(NEARLY_FULL);
        }
        session.shed(window, output);
        let mut measured = session.measure();
        let mut asked = self
            .ask(run, &self.request(run, session), true, RUN_KIND)
            .await?;
        if asked.too_long && session.too_long(window, output) {
            measured = session.measure();
            let first = asked.spent;
            session.slow |= asked.slow;
            let slow = asked.slow;
            asked = self
                .ask(run, &self.request(run, session), true, RUN_KIND)
                .await?;
            asked.spent += first;
            asked.slow |= slow;
        }
        session.plain |= asked.plain;
        session.slow |= asked.slow;
        let Asked {
            out, spent, failed, ..
        } = asked;
        session.counted(
            measured,
            out.usage.input + out.usage.cache_read + out.usage.cache_write,
        );
        if let Some(why) = failed {
            return Ok(Err(Outcome::Failed(why)));
        }
        self.db
            .record_run_step(self.ctx, &run.id, spent, session.seen)
            .await?;
        if out.stop == StopReason::Refusal && out.calls.is_empty() && out.text.trim().is_empty() {
            return Ok(Err(Outcome::Failed(
                "the provider declined to answer this".to_owned(),
            )));
        }

        let mut step = Step {
            index,
            text: out.text,
            parts: out.parts,
            cut: out.stop == StopReason::MaxTokens,
            calls: out.calls.into_iter().take(MAX_CALLS_PER_STEP).collect(),
            too_big: Vec::new(),
            results: Vec::new(),
            first_seq: 0,
        };
        let mut said = Vec::new();
        if !step.text.trim().is_empty() {
            said.push(MessagePart::Text(step.text.clone()));
        }
        for call in &step.calls {
            let (call, _) = session.catalog().apart(call);
            let input = call.input.to_string();
            let big = input.len() > MAX_TOOL_INPUT_BYTES;
            said.push(MessagePart::ToolCall {
                id: call.id.clone(),
                name: call.name.clone(),
                input: if big { "{}".to_owned() } else { input },
            });
            step.too_big.push(big);
        }
        let assistant = step.assistant_parts();
        if !assistant.is_empty() {
            push(&mut session.conversation, Role::Assistant, assistant);
        }
        if !said.is_empty() {
            match self.post(run, index, "a", said).await? {
                Ok(seq) => step.first_seq = seq,
                Err(why) => return Ok(Err(Outcome::Failed(why))),
            }
        }
        if step.calls.is_empty() {
            if step.cut && !step.text.trim().is_empty() {
                // It goes on from where it was cut, in another message.
                return Ok(Ok(step));
            }
            if self.read_new(run, session).await? > 0 {
                // Someone wrote while the model answered: it reads that before it is done.
                return Ok(Ok(step));
            }
            return Ok(Err(Outcome::Done));
        }
        Ok(Ok(step))
    }

    /// Writes one message of the run to the thread. The key makes a retried step write once.
    /// `Ok(seq)` is where it sits in the thread; `Err` is why the run cannot go on.
    async fn post(
        &self,
        run: &Run,
        step: u32,
        half: &str,
        parts: Vec<MessagePart>,
    ) -> Result<Result<i64, String>, StoreError> {
        let parts = match MessageParts::new(parts) {
            Ok(parts) => parts,
            Err(error) => return Ok(Err(error.to_string())),
        };
        let key = format!("run:{}:{step}:{half}", run.id);
        let Some(posted) = self
            .db
            .post_agent_message(self.ctx, &run.thread, &run.agent, parts, Some(key))
            .await?
        else {
            return Ok(Err("the agent is no longer in the thread".to_owned()));
        };
        // `seen` stays where it is: a message another wrote just before this one is not read
        // yet, and the run's own messages are skipped by author when they are read.
        let seq = posted.message.seq;
        if posted.created {
            self.events.emit(RunEvent::Message(posted.message)).await;
        }
        Ok(Ok(seq))
    }

    /// Adds what others wrote since the run last looked. How many messages that was.
    async fn read_new(&self, run: &Run, session: &mut Session) -> Result<usize, StoreError> {
        let mut rows = self
            .db
            .history_page(self.ctx, &run.thread, session.seen, None, 50)
            .await?;
        rows.reverse();
        let mut added = 0;
        for row in &rows {
            session.seen = session.seen.max(row.seq);
            if row.agent.as_deref() == Some(run.agent.as_str()) || row.text.trim().is_empty() {
                continue;
            }
            session.asked(&row.text);
            push_row(&mut session.conversation, row, run.agent.as_str());
            self.show_files(run, row, session).await;
            added += 1;
        }
        Ok(added)
    }
}
