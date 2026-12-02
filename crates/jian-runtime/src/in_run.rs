//! A run's request while it grows: how big it is, and turning it into a summary when the next
//! answer would no longer fit.
//!
//! The summary is asked for with the conversation's own request and one more line, so the
//! provider reads all of it from its cache: written apart, the same summary would pay for the
//! whole conversation again. It replaces everything the run has read, its own steps included, and
//! goes into the thread as a checkpoint, so later runs start from it too.

mod fullness;
mod restart;
mod screens;

use fullness::tool_tokens;
pub(crate) use fullness::{compact_point, summary_from};
pub(crate) use restart::{CHECKPOINT_TASK, summary_block};
pub(crate) use screens::{THE_SCREEN, forget_screens, push};

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Mutex;

use jian_llm::{Load, Message as LlmMessage, Part, Role, TextBlock, ToolCall, ToolSpec};
use serde_json::json;

use crate::catalog::{FIND, ToolCatalog};
use crate::guard::GuardState;
use crate::plan::kept::Kept;

/// What a token estimate is off by until the provider has counted a request.
const FIRST_SCALE: f64 = 1.15;

/// A run's conversation as it is sent.
#[allow(
    clippy::struct_excessive_bools,
    reason = "each is a fact of its own, not a state among others"
)]
pub(crate) struct Session {
    /// What the model is told first, without the summary.
    base: Vec<TextBlock>,
    summary: Option<TextBlock>,
    /// The conversation so far.
    pub(crate) conversation: Vec<LlmMessage>,
    /// The newest message of the thread the run has read.
    pub(crate) seen: i64,
    /// What this turn has that the next will not.
    turn: String,
    /// What people asked in this run, oldest first.
    asked: Vec<String>,
    /// The agent said to summarize before the next step.
    summary_wanted: bool,
    /// The agent was told that it may.
    told_nearly_full: bool,
    /// What people wrote in the part that is summarized.
    pub(crate) words: Option<String>,
    /// Where in the thread the turn this run answers begins.
    pub(crate) turn_from: i64,
    /// The files the run changed, the last changed last.
    changed: Vec<String>,
    tools: u64,
    scale: f64,
    failures: u8,
    failed_at: u64,
    /// What each call of the run last gave, by the tool and its input, as a hash.
    given: HashMap<(String, String), u64>,
    /// What the guard rail remembers of the run.
    pub(crate) guard: Mutex<GuardState>,
    /// What the run's plans have in hand.
    pub(crate) plans: Mutex<Kept>,
    catalog: ToolCatalog,
    specs: Vec<ToolSpec>,
    deferred: Vec<String>,
    /// What the calls of the conversation loaded.
    pub(crate) loads: Vec<Load>,
    /// The provider refused the forms only its newest models take.
    pub(crate) plain: bool,
    /// The provider would not answer faster.
    pub(crate) slow: bool,
    /// How many summaries the run went on from.
    restarts: u32,
}

impl Session {
    pub(crate) fn new(mut system: Vec<TextBlock>, summarized: bool, catalog: ToolCatalog) -> Self {
        let summary = if summarized { system.pop() } else { None };
        let (specs, deferred) = (catalog.specs(), catalog.deferred());
        let sent = specs.iter().filter(|tool| !deferred.contains(&tool.name));
        Self {
            base: system,
            summary,
            conversation: Vec::new(),
            seen: 0,
            turn: String::new(),
            asked: Vec::new(),
            summary_wanted: false,
            told_nearly_full: false,
            words: None,
            turn_from: 0,
            changed: Vec::new(),
            tools: sent.map(tool_tokens).sum(),
            scale: FIRST_SCALE,
            failures: 0,
            failed_at: 0,
            given: HashMap::new(),
            guard: Mutex::default(),
            plans: Mutex::default(),
            catalog,
            specs,
            deferred,
            loads: Vec::new(),
            plain: false,
            slow: false,
            restarts: 0,
        }
    }

    /// The tools of the run.
    pub(crate) fn catalog(&self) -> &ToolCatalog {
        &self.catalog
    }

    /// What the model may read of each tool of the run.
    pub(crate) fn specs(&self) -> &[ToolSpec] {
        &self.specs
    }

    /// The tools that are hidden until they are loaded.
    pub(crate) fn deferred(&self) -> &[String] {
        &self.deferred
    }

    /// The names of the tools loaded so far.
    pub(crate) fn loaded(&self) -> Vec<String> {
        let all = self.loads.iter().flat_map(|load| &load.tools);
        all.cloned().collect()
    }

    /// Whether the model had read the tool `name` when it made `calls`: what one of them loaded,
    /// another was written without.
    pub(crate) fn had(&self, name: &str, calls: &[ToolCall]) -> bool {
        self.loads
            .iter()
            .filter(|load| calls.iter().all(|call| call.id != load.call))
            .any(|load| load.tools.iter().any(|tool| tool == name))
    }

    /// The answer to `call` loads `names`.
    pub(crate) fn loaded_by(&mut self, call: &str, names: &[String]) {
        if names.is_empty() {
            return;
        }
        self.loads.push(Load {
            call: call.to_owned(),
            tools: names.to_vec(),
        });
    }

    /// Puts back a call that loaded `names` in an earlier turn, with its answer. It ends on the
    /// agent's words: a call that was the last thing before a person's would read as one the
    /// model is still in the middle of, and some refuse that without what it thought.
    pub(crate) fn replay(&mut self, id: &str, names: &[String]) {
        if names.is_empty() {
            return;
        }
        let call = Part::ToolUse {
            id: id.to_owned(),
            name: FIND.to_owned(),
            input: json!({ "queries": names }),
        };
        let result = Part::ToolResult {
            id: id.to_owned(),
            text: format!("Loaded: {}.", names.join(", ")),
            is_error: false,
        };
        push(&mut self.conversation, Role::Assistant, vec![call]);
        push(&mut self.conversation, Role::User, vec![result]);
        let said = vec![Part::Text(TextBlock::new("Loaded."))];
        push(&mut self.conversation, Role::Assistant, said);
        self.loaded_by(id, names);
    }

    /// The same at the start of a conversation, which a person's side opens.
    pub(crate) fn reopen(&mut self, names: &[String]) {
        if names.is_empty() {
            return;
        }
        self.note("Tools you loaded earlier in this conversation:");
        // Another id than the one before a summary, whose answer is gone.
        self.replay(&format!("load_0_{}", self.restarts), names);
    }

    pub(crate) fn system(&self) -> Vec<TextBlock> {
        self.base.iter().chain(&self.summary).cloned().collect()
    }

    /// Opens the turn: what changes from turn to turn, before the messages it answers.
    pub(crate) fn open(&mut self, turn: String) {
        push(
            &mut self.conversation,
            Role::User,
            vec![Part::Text(TextBlock::new(turn.clone()))],
        );
        self.turn = turn;
    }

    /// Adds a line from Jian as the newest message.
    pub(crate) fn note(&mut self, text: &str) {
        push(
            &mut self.conversation,
            Role::User,
            vec![Part::Text(TextBlock::new(text))],
        );
    }

    /// Someone's words, read in this run.
    pub(crate) fn asked(&mut self, text: &str) {
        self.asked.push(text.to_owned());
    }

    /// Whether `call` gave just what the same call gave the last time in this run, which the model
    /// still has in front of it. Asked once for each result: it is what the next is held to.
    pub(crate) fn repeats(&mut self, call: &ToolCall, text: &str) -> bool {
        let mut hasher = DefaultHasher::new();
        text.hash(&mut hasher);
        let hash = hasher.finish();
        let key = (call.name.clone(), call.input.to_string());
        self.given.insert(key, hash) == Some(hash)
    }

    /// Whether the model has the whole of `text` in front of it: what a tool returned in this run
    /// or, as it is remembered, in the one before.
    pub(crate) fn shows(&self, text: &str) -> bool {
        self.conversation
            .iter()
            .flat_map(|message| &message.parts)
            .any(|part| match part {
                Part::ToolResult { text: shown, .. } => shown == text,
                Part::Text(block) => block.text.contains(text),
                _ => false,
            })
    }
}

#[cfg(test)]
mod tests {
    use super::screens::{LAST_SCREENS, MOST_SCREENS};
    use super::*;

    fn step(id: &str, size: usize) -> Vec<LlmMessage> {
        let thinking = Part::Thinking {
            text: String::new(),
            signature: Some("sealed".to_owned()),
        };
        let call = Part::ToolUse {
            id: id.to_owned(),
            name: "shell".to_owned(),
            input: serde_json::json!({}),
        };
        let result = Part::ToolResult {
            id: id.to_owned(),
            text: "x".repeat(size),
            is_error: false,
        };
        let message = |role, parts| LlmMessage { role, parts };
        vec![
            message(Role::Assistant, vec![thinking, call]),
            message(Role::User, vec![result]),
        ]
    }

    fn thoughts(session: &Session) -> usize {
        let parts = session.conversation.iter().flat_map(|m| &m.parts);
        parts.filter(|p| matches!(p, Part::Thinking { .. })).count()
    }

    #[test]
    fn what_was_thought_goes_when_its_past_is_cut_and_stays_when_it_is_not() {
        let mut session = Session::new(
            Vec::new(),
            false,
            ToolCatalog::new(&crate::tool::Tools::new(), false),
        );
        session.conversation = [step("a", 80_000), step("b", 80_000)].concat();
        session.shed(1_000_000, 1_000);
        assert_eq!(thoughts(&session), 2);

        session.shed(40_000, 1_000);
        assert_eq!(thoughts(&session), 0);
        let last = session.conversation.last().map(|m| &m.parts[0]);
        assert!(matches!(last, Some(Part::ToolResult { text, .. }) if text.len() == 80_000));
    }

    fn session() -> Session {
        let catalog = ToolCatalog::new(&crate::tool::Tools::new(), false);
        Session::new(Vec::new(), false, catalog)
    }

    #[test]
    fn the_files_a_run_changed_are_named_after_a_summary_the_last_one_last() {
        let mut session = session();
        let call = |name: &str, input| Part::ToolUse {
            id: "c".to_owned(),
            name: name.to_owned(),
            input,
        };
        let path = |path: &str| json!({ "path": path });
        session.conversation = vec![LlmMessage {
            role: Role::Assistant,
            parts: vec![
                call("write_file", path("a.rs")),
                call("read_file", path("read.rs")),
                call(
                    "edit_file",
                    json!({ "files": [{ "path": "b.rs" }, { "path": "c.rs" }] }),
                ),
                call(
                    "apply_patch",
                    json!({ "patch": "--- a/d.rs\n+++ b/d.rs\n@@" }),
                ),
                call("write_file", path("a.rs")),
            ],
        }];
        session.restart("Goal: pears.", &[]);
        let told = format!("{:?}", session.conversation);
        assert!(
            told.contains("the last one last: b.rs, c.rs, d.rs, a.rs."),
            "{told}"
        );
        // Those of before the last summary are still known after the next one.
        session.restart("Goal: pears.", &[]);
        assert!(format!("{:?}", session.conversation).contains("b.rs, c.rs, d.rs, a.rs."));
    }

    #[test]
    fn the_last_screens_stay_and_what_was_attached_always_does() {
        let picture = || Part::Image {
            media_type: "image/jpeg".to_owned(),
            data: "x".to_owned(),
        };
        let mut all = vec![LlmMessage {
            role: Role::User,
            parts: vec![Part::Text(TextBlock::new("look at this")), picture()],
        }];
        let pictures = |all: &[LlmMessage]| {
            let parts = all.iter().flat_map(|message| &message.parts);
            parts
                .filter(|part| matches!(part, Part::Image { .. }))
                .count()
        };
        for taken in 1..MOST_SCREENS {
            let screen = vec![Part::Text(TextBlock::new(THE_SCREEN)), picture()];
            push(&mut all, Role::User, screen);
            push(
                &mut all,
                Role::Assistant,
                vec![Part::Text(TextBlock::new("ok"))],
            );
            forget_screens(&mut all);
            assert_eq!(pictures(&all), taken + 1);
        }
        let screen = vec![Part::Text(TextBlock::new(THE_SCREEN)), picture()];
        push(&mut all, Role::User, screen);
        forget_screens(&mut all);
        assert_eq!(pictures(&all), LAST_SCREENS + 1);
        assert!(matches!(all[0].parts[1], Part::Image { .. }));
        assert!(matches!(all.last().unwrap().parts[1], Part::Image { .. }));
    }

    #[test]
    fn an_agent_is_told_how_full_its_conversation_is_once_it_is_worth_knowing() {
        let mut session = session();
        assert_eq!(session.fullness(0, 72_000), None);
        session.conversation = step("a", 160_000);
        let told = session.fullness(0, 72_000).unwrap();
        assert!(told.contains("63%") || told.contains("64%"), "{told}");
        // What the turn is about to add counts.
        session.conversation = step("a", 80_000);
        assert_eq!(session.fullness(0, 72_000), None);
        assert!(session.fullness(80_000, 72_000).is_some());
    }

    /// Beside a conversation that fills 85% of what a model reads there is room for an answer and
    /// for a summary, and never more is asked for than the model would take.
    #[test]
    fn what_a_model_may_write_shrinks_as_the_conversation_fills() {
        let mut session = session();
        assert_eq!(session.answer_room(200_000, 50_000), 50_000);
        session.conversation = step("a", 680_000);
        let room = session.answer_room(200_000, 50_000);
        let held = u32::try_from(session.size()).unwrap();
        assert!(room < 50_000 && held + room <= 200_000, "{held} and {room}");
        // Full to the brim it is still asked: the provider says whether it fits.
        session.conversation = step("a", 900_000);
        assert_eq!(session.answer_room(200_000, 50_000), 4_096);
        assert_eq!(session.answer_room(200_000, 1_000), 1_000);
    }
}
