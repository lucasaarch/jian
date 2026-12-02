//! A run's request while it grows: how big it is, and turning it into a summary when the next
//! answer would no longer fit.
//!
//! The summary is asked for with the conversation's own request and one more line, so the
//! provider reads all of it from its cache: written apart, the same summary would pay for the
//! whole conversation again. It replaces everything the run has read, its own steps included, and
//! goes into the thread as a checkpoint, so later runs start from it too.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Mutex;

use jian_llm::{Load, Message as LlmMessage, Part, Role, TextBlock, ToolCall, ToolSpec};
use serde_json::json;

use crate::catalog::{FIND, ToolCatalog};
use crate::context::{BYTES_PER_TOKEN, SUMMARY_AT_PERCENT, SUMMARY_FROM_PERCENT, estimate_tokens};
use crate::guard::GuardState;
use crate::plan::kept::Kept;

/// What a token estimate is off by until the provider has counted a request.
const FIRST_SCALE: f64 = 1.15;
/// A summary that failed is tried again only once the request grew by this share, in percent.
const RETRY_GROWTH_PERCENT: u64 = 25;
/// And at most this many times in a run: each try is paid for.
const MAX_FAILURES: u8 = 2;
/// How much of what people asked is kept word for word beside a summary, in bytes.
const KEPT_ASKED_BYTES: usize = 80_000;

/// The least a model is given to write, whatever is left, and what is spared beside it.
const LEAST_ANSWER: u32 = 4_096;
const ANSWER_MARGIN: u64 = 1_000;
/// From what share of the size at which it is summarized an agent is told how full it is.
const WORTH_TELLING_PERCENT: u64 = 50;
/// The tools that change files, and how many of the files they changed are named after a summary.
const CHANGING: [&str; 3] = ["edit_file", "write_file", "apply_patch"];
const MAX_CHANGED: usize = 20;

/// What the model is told, as the newest message, when its conversation has to be summarized.
pub(crate) const CHECKPOINT_TASK: &str = "This conversation no longer fits. Write the record you \
     will go on from: everything above is about to be replaced by it, and nothing else of it will \
     be left. Do not call a tool and do not answer anyone; write only the record, in the language \
     of the conversation, under these headings:\n\
     Goal: what was asked, in the words that matter, and what is still wanted.\n\
     Decided: what people chose, corrected or ruled out, and their standing preferences.\n\
     Done: what was made, changed or found, with exact names, paths, numbers and ids.\n\
     Now: what was under way, its state, and what failed and why.\n\
     Next: the next concrete step, and what is owed to whom.";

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

    fn estimate(&self) -> u64 {
        let system: u64 = self.system().iter().map(|b| estimate_tokens(&b.text)).sum();
        let said: u64 = self
            .conversation
            .iter()
            .flat_map(|message| &message.parts)
            .map(part_tokens)
            .sum();
        let loaded = self.loads.iter().flat_map(|load| &load.tools);
        let loaded: u64 = loaded
            .filter_map(|name| self.catalog.spec(name))
            .map(tool_tokens)
            .sum();
        self.tools + loaded + system + said
    }

    /// Tokens the request holds, as the provider counts them.
    fn size(&self) -> u64 {
        scaled(self.estimate(), self.scale)
    }

    /// The provider counted the request just sent.
    pub(crate) fn counted(&mut self, estimated: u64, tokens: u64) {
        if estimated > 0 && tokens > 0 {
            #[allow(clippy::cast_precision_loss, reason = "a ratio of token counts")]
            let scale = tokens as f64 / estimated as f64;
            self.scale = scale.clamp(0.2, 3.0);
        }
    }

    /// The estimate the next count is read against.
    pub(crate) fn measure(&self) -> u64 {
        self.estimate()
    }

    /// Whether to summarize before the next step: at `point` tokens, or before it when the agent
    /// said so.
    pub(crate) fn is_full(&self, point: u64) -> bool {
        let size = self.size();
        (size >= point || self.summary_wanted)
            && self.failures < MAX_FAILURES
            && size * 100 >= self.failed_at * (100 + RETRY_GROWTH_PERCENT)
    }

    /// The agent wants the conversation summarized, which holds `from` tokens or more. Whether it
    /// will be.
    pub(crate) fn want_summary(&mut self, from: u64) -> bool {
        self.summary_wanted = self.size() >= from;
        self.summary_wanted
    }

    /// Whether the agent has to be told now that it may have the conversation summarized: once, as
    /// it comes to hold `from` tokens.
    pub(crate) fn nearly_full(&mut self, from: u64) -> bool {
        let now = !self.told_nearly_full && self.size() >= from;
        self.told_nearly_full |= now;
        now
    }

    /// How much of what a model reads, `window` tokens, is left for what it writes, at most `most`.
    /// What is counted before the provider has counted anything is an estimate, so some is spared.
    pub(crate) fn answer_room(&self, window: u32, most: u32) -> u32 {
        let held = self.size() * 105 / 100 + ANSWER_MARGIN;
        let left = u64::from(window).saturating_sub(held);
        most.min(u32::try_from(left).unwrap_or(u32::MAX))
            .max(most.min(LEAST_ANSWER))
    }

    pub(crate) fn failed(&mut self) {
        self.summary_wanted = false;
        self.failures += 1;
        self.failed_at = self.size();
    }

    /// The conversation from here on: the summary, the tools that stay loaded, and what was asked
    /// of this run.
    pub(crate) fn restart(&mut self, summary: &str, loaded: &[String]) {
        self.summary = Some(summary_block(summary));
        self.note_changed();
        self.conversation.clear();
        self.given.clear();
        self.loads.clear();
        self.restarts += 1;
        self.reopen(loaded);
        self.tell_words();
        self.failures = 0;
        self.failed_at = 0;
        self.summary_wanted = false;
        self.told_nearly_full = false;
        let mut room = KEPT_ASKED_BYTES;
        let mut kept: Vec<&str> = Vec::new();
        for text in self.asked.iter().rev() {
            let Some(left) = room.checked_sub(text.len()) else {
                break;
            };
            room = left;
            kept.push(text);
        }
        kept.reverse();
        let mut parts = vec![Part::Text(TextBlock::new(self.turn.clone()))];
        parts.extend(
            kept.into_iter()
                .map(|text| Part::Text(TextBlock::new(text))),
        );
        parts.push(Part::Text(TextBlock::new(
            "You were already working on this: the record in your instructions says how far you \
             got. Go on from there, without starting over.",
        )));
        if !self.changed.is_empty() {
            parts.push(Part::Text(TextBlock::new(format!(
                "Files you changed in this run, the last one last: {}. Read one again before you \
                 rely on what it holds.",
                self.changed.join(", ")
            ))));
        }
        push(&mut self.conversation, Role::User, parts);
    }

    /// Tells the model what people wrote in the part that is summarized: before everything else,
    /// where it stays the same from one turn to the next.
    pub(crate) fn tell_words(&mut self) {
        if let Some(words) = &self.words {
            let part = Part::Text(TextBlock::new(words.clone()));
            push(&mut self.conversation, Role::User, vec![part]);
        }
    }

    /// Takes down the files the steps in front of the model changed, before they are gone.
    fn note_changed(&mut self) {
        for part in self.conversation.iter().flat_map(|message| &message.parts) {
            if let Part::ToolUse { name, input, .. } = part
                && CHANGING.contains(&name.as_str())
            {
                for path in paths(input) {
                    self.changed.retain(|known| *known != path);
                    self.changed.push(path);
                }
            }
        }
        let over = self.changed.len().saturating_sub(MAX_CHANGED);
        self.changed.drain(..over);
    }

    /// How near the conversation is to being summarized, once it is worth knowing: an agent that
    /// cannot see it fill up cannot choose to finish something first. `more` are the bytes of what
    /// the turn still adds.
    pub(crate) fn fullness(&self, more: usize, point: u64) -> Option<String> {
        let more = scaled(more as u64 / BYTES_PER_TOKEN, self.scale);
        let share = (self.size() + more) * 100 / point.max(1);
        (share >= WORTH_TELLING_PERCENT).then(|| {
            format!(
                "This conversation is at about {}% of the size at which Jian summarizes it.",
                share.min(100)
            )
        })
    }

    /// The provider says the request does not fit: what was reckoned is too little. Cuts older
    /// results to a size that fits by a stricter reckoning; `false` when there is none to cut.
    pub(crate) fn too_long(&mut self, window: u32, output: u32) -> bool {
        #[allow(clippy::cast_precision_loss, reason = "a ratio of token counts")]
        let full = f64::from(window) / self.estimate().max(1) as f64;
        self.scale = (self.scale * 1.3).max(full * 1.05);
        self.shed(window, output)
    }

    /// Cuts what this run's older steps returned, when the request would not fit at all;
    /// whether anything was cut. The newest step stays whole: the model is about to read it. What the model thought goes
    /// with the cut: a provider refuses thinking whose past was changed, and takes none at all.
    pub(crate) fn shed(&mut self, window: u32, output: u32) -> bool {
        let limit = u64::from(window.saturating_sub(output));
        let newest = self.conversation.len().saturating_sub(1);
        let mut cut = false;
        for at in 0..newest {
            if self.size() <= limit {
                break;
            }
            for part in &mut self.conversation[at].parts {
                if let Part::ToolResult { text, .. } = part {
                    let short = crate::results::fit(text, 400, None);
                    cut |= short != *text;
                    *text = short;
                }
            }
        }
        if cut {
            // What is above is no longer what it was.
            self.given.clear();
            for message in &mut self.conversation {
                message.parts.retain(|part| {
                    !matches!(part, Part::Thinking { .. } | Part::RedactedThinking(_))
                });
            }
            self.conversation
                .retain(|message| !message.parts.is_empty());
        }
        cut
    }
}

/// The files a call that changes files names.
fn paths(input: &serde_json::Value) -> Vec<String> {
    let patched = input["patch"].as_str().unwrap_or_default();
    let patched = patched
        .lines()
        .filter_map(|line| line.strip_prefix("+++ "))
        .map(|path| path.trim().strip_prefix("b/").unwrap_or(path.trim()));
    let files = input["files"].as_array().into_iter().flatten();
    let named = files
        .chain([input])
        .filter_map(|file| file["path"].as_str());
    patched.chain(named).map(str::to_owned).collect()
}

/// Where a conversation with a model that reads `window` tokens is summarized at the latest.
pub(crate) fn compact_point(window: u32) -> u64 {
    u64::from(window) * SUMMARY_AT_PERCENT / 100
}

/// Where the agent may have it summarized.
pub(crate) fn summary_from(window: u32) -> u64 {
    u64::from(window) * SUMMARY_FROM_PERCENT / 100
}

/// How a summary is told to the model.
pub(crate) fn summary_block(summary: &str) -> TextBlock {
    TextBlock::new(format!(
        "Summary of the conversation before the messages below:\n{summary}"
    ))
}

#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "an estimate of tokens, which is never negative nor near the limits"
)]
fn scaled(tokens: u64, scale: f64) -> u64 {
    (tokens as f64 * scale) as u64
}

fn tool_tokens(tool: &ToolSpec) -> u64 {
    estimate_tokens(&tool.name)
        + estimate_tokens(&tool.description)
        + estimate_tokens(&tool.input_schema.to_string())
}

fn part_tokens(part: &Part) -> u64 {
    match part {
        Part::Text(block) => estimate_tokens(&block.text),
        // A picture's cost follows its size in pixels, which is not known here: the most it takes.
        Part::Image { .. } => 1_600,
        Part::Thinking { text, signature } => {
            let signed = signature.as_ref().map_or(0, String::len) as u64;
            estimate_tokens(text) + signed / BYTES_PER_TOKEN
        }
        Part::ToolUse { name, input, .. } => {
            estimate_tokens(name) + estimate_tokens(&input.to_string())
        }
        Part::RedactedThinking(data) => estimate_tokens(data),
        Part::ToolResult { text, .. } => estimate_tokens(text),
    }
}

/// What is before each picture of a screen.
pub(crate) const THE_SCREEN: &str = "The screen:";
/// What is in the place of one that is told no more.
const A_SCREEN_BEFORE: &str = "(what the screen showed before)";
/// A picture is dear and the last are what counts, but each time one goes, what is after it is not
/// read from the cache: they go together, once there are this many.
const MOST_SCREENS: usize = 12;
const LAST_SCREENS: usize = 3;

/// Takes the pictures of the screen out that are of no more use. What someone attached stays.
pub(crate) fn forget_screens(conversation: &mut [LlmMessage]) {
    let mut at = Vec::new();
    for (message, one) in conversation.iter().enumerate() {
        for (part, pair) in one.parts.windows(2).enumerate() {
            if let [Part::Text(mark), Part::Image { .. }] = pair
                && mark.text == THE_SCREEN
            {
                at.push((message, part + 1));
            }
        }
    }
    if at.len() < MOST_SCREENS {
        return;
    }
    for &(message, part) in &at[..at.len() - LAST_SCREENS] {
        conversation[message].parts[part] = Part::Text(TextBlock::new(A_SCREEN_BEFORE));
    }
}

/// Adds `parts` to the conversation, joining the last message when it has the same role: a
/// provider reads two messages in a row from one side as one.
pub(crate) fn push(conversation: &mut Vec<LlmMessage>, role: Role, parts: Vec<Part>) {
    match conversation.last_mut() {
        Some(last) if last.role == role => last.parts.extend(parts),
        _ => conversation.push(LlmMessage { role, parts }),
    }
}

#[cfg(test)]
mod tests {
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
