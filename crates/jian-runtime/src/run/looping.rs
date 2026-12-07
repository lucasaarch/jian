//! The loop of a run: step after step until the model answers without a tool, and the last
//! words of a run that used every step.

use jian_core::MessagePart;
use jian_llm::{Part, Role, TextBlock};
use jian_skills::RunSkills;
use jian_store::{ObjectiveState, Run, RunOrigin, StoreError};

use crate::catalog::ToolCatalog;
use crate::context::{StoreHistory, build_context};
use crate::in_run::{Session, push};
use crate::prompt::{Audience, system_blocks, turn_context};
use crate::recall::memories_for_turn;

use super::history::{lasting, mark_history, newest_turn, push_history, push_row};
use super::loads::{Replay, kept};
use super::step::Step;
use super::{Outcome, RUN_KIND, Runner};

/// What the model is told when its answer was cut at the most it may write.
const GO_ON: &str = "Your answer was cut at the most you may write at once. Go on from exactly \
     where it stopped, without repeating any of it.";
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
                .skills_for_run(
                    self.db,
                    self.ctx,
                    &run.agent,
                    &self.tools.names(),
                    self.machine.ready_plugins(),
                )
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
        let places = self.places().await;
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
}
