//! Starting the conversation over from a summary.

use jian_llm::{Part, Role, TextBlock};

use super::{Session, push};

/// How much of what people asked is kept word for word beside a summary, in bytes.
const KEPT_ASKED_BYTES: usize = 80_000;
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

impl Session {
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

/// How a summary is told to the model.
pub(crate) fn summary_block(summary: &str) -> TextBlock {
    TextBlock::new(format!(
        "Summary of the conversation before the messages below:\n{summary}"
    ))
}
