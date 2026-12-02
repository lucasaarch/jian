//! Asking the model: the request of a step, what a call costs, and the summary that lets a
//! long conversation go on.

use jian_core::{MAX_TOOL_INPUT_BYTES, MessagePart};
use jian_llm::{Cache, CacheHold, OnDemand, Params, Part, Request, Role, StopReason, TextBlock};
use jian_store::{Run, RunOrigin, StoreError, UsageOf};

use crate::compact::{CLAIM_TTL_MS, THREAD_COMPACT_KIND};
use crate::in_run::{CHECKPOINT_TASK, Session, push, summary_from};
#[cfg(feature = "machines")]
use crate::tools::machine_tools::USE_MACHINE;
use crate::tools::summary_tools::SUMMARIZE;
use crate::words::{words_room, words_text};

use super::loads::kept;
use super::step::Step;
use super::stream::{Asked, StepOut};
use super::{Activity, MAX_CALLS_PER_STEP, Outcome, RUN_KIND, RunEvent, Runner};

/// The most tokens a summary of the conversation may take.
const SUMMARY_TOKENS: u32 = 32_000;
/// What it is told once, when it may have the conversation summarized.
const NEARLY_FULL: &str = "This conversation is nearly full. Go on, and call `summarize` at the \
     next point where nothing is half done. A little further on it is done for you, wherever you \
     are.";
impl Runner<'_> {
    /// The most tokens the model may write in one step.
    fn output(&self) -> u32 {
        self.config.max_output_tokens.min(self.model.max_output)
    }

    /// The size at which the conversation is summarized.
    pub(super) fn point(&self) -> u64 {
        self.model.point()
    }

    /// The request of the next step.
    pub(super) fn request(&self, run: &Run, session: &Session) -> Request {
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
    pub(super) async fn over_quota(&self) -> Result<Option<String>, StoreError> {
        match self.db.check_token_quota(self.ctx, (self.now)()).await {
            Ok(()) => Ok(None),
            Err(StoreError::QuotaExceeded(what)) => Ok(Some(format!("over the {what} limit"))),
            Err(other) => Err(other),
        }
    }

    /// Writes down what one call of the run's model used, and what that cost where it is known.
    pub(super) async fn record(
        &self,
        run: &Run,
        out: &StepOut,
        what: &str,
    ) -> Result<u64, StoreError> {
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
    pub(super) async fn peoples_words(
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
    pub(super) async fn places(&self) -> Option<String> {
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
    pub(super) async fn ask_model(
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
}
