//! What the panel tells the host of the agents' runs, and what the host makes of it. Nothing here
//! touches Tauri or the system, so it is tested anywhere.

use std::collections::VecDeque;

/// The most of what was left that is told, in characters.
pub const MAX_CHARS: usize = 180;
/// How many ended runs are remembered, so that one told twice is notified once. A socket that
/// reconnects replays a few deltas the panel already had.
const REMEMBERED: usize = 64;

/// What a run left for the person when it ended.
#[derive(Debug, PartialEq, Eq)]
pub enum Left {
    /// What it said last, in Markdown.
    Said(String),
    /// The question it waits for the answer to.
    Asked(String),
    /// Why it could not go on.
    Failed(String),
}

impl Left {
    /// What the panel sent: `kind` is `said`, `asked` or `failed`. Any other is no notice.
    pub fn from_panel(kind: &str, text: String) -> Option<Self> {
        match kind {
            "said" => Some(Self::Said(text)),
            "asked" => Some(Self::Asked(text)),
            "failed" => Some(Self::Failed(text)),
            _ => None,
        }
    }

    /// The notice's body: plain words, and short.
    pub fn said(&self) -> String {
        match self {
            Self::Said(text) | Self::Asked(text) => plain(text),
            Self::Failed(why) => plain(&format!("It could not go on: {why}")),
        }
    }
}

/// "N agents are working", as the tray says it.
pub fn agents_said(agents: usize) -> String {
    match agents {
        0 => "No agent is working".to_owned(),
        1 => "1 agent is working".to_owned(),
        more => format!("{more} agents are working"),
    }
}

/// Markdown as a line of plain words: a notice shows its marks as they are written.
pub fn plain(text: &str) -> String {
    let mut words: Vec<&str> = Vec::new();
    for line in text.lines() {
        let line = line.trim_start_matches(['#', '>', '-', '*', '+', ' ', '\t', '|']);
        // The fence of some code, and what its language is.
        if !line.starts_with("```") {
            words.extend(line.split_whitespace());
        }
    }
    let line = words.join(" ").replace("**", "").replace('`', "");
    if line.chars().count() <= MAX_CHARS {
        return line;
    }
    let cut: String = line.chars().take(MAX_CHARS).collect();
    format!("{}…", cut.trim_end())
}

/// The runs whose end was already heard.
#[derive(Default)]
pub struct Told(VecDeque<String>);

impl Told {
    /// Whether an end is to be told: the person wants notices, the window is not in front of them,
    /// and this run's end was not heard before. Heard in front, it is not told later either.
    pub fn should_tell(&mut self, run: &str, wanted: bool, in_front: bool) -> bool {
        if self.0.iter().any(|known| known == run) {
            return false;
        }
        if self.0.len() == REMEMBERED {
            self.0.pop_front();
        }
        self.0.push_back(run.to_owned());
        wanted && !in_front
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_ended_while_hidden_notifies_once() {
        let mut told = Told::default();
        assert!(told.should_tell("run-1", true, false));
        // The same end, replayed after the socket came back.
        assert!(!told.should_tell("run-1", true, false));
        assert!(told.should_tell("run-2", true, false));
    }

    #[test]
    fn a_run_ended_while_in_front_does_not_notify() {
        let mut told = Told::default();
        assert!(!told.should_tell("run-1", true, true));
        // Hidden afterwards, it is still no news.
        assert!(!told.should_tell("run-1", true, false));
        // Nor when the person wants none.
        assert!(!told.should_tell("run-2", false, false));
    }

    #[test]
    fn the_oldest_end_is_forgotten_not_the_newest() {
        let mut told = Told::default();
        for n in 0..=REMEMBERED {
            assert!(told.should_tell(&format!("run-{n}"), true, false));
        }
        assert!(!told.should_tell(&format!("run-{REMEMBERED}"), true, false));
        assert!(told.should_tell("run-0", true, false));
    }

    #[test]
    fn the_tray_counts_agents_from_the_panel() {
        assert_eq!(agents_said(0), "No agent is working");
        assert_eq!(agents_said(1), "1 agent is working");
        assert_eq!(agents_said(3), "3 agents are working");
    }

    #[test]
    fn what_is_told_has_no_marks_and_is_short() {
        for (text, told) in [
            ("It is **done**.", "It is done."),
            ("# Report\n\n- One\n- Two `x`\n", "Report One Two x"),
            (
                "> quoted\n\n```rust\nfn main() {}\n```\nend",
                "quoted fn main() {} end",
            ),
            ("2 * 3 < 7 & a_b", "2 * 3 < 7 & a_b"),
            ("  \n\t", ""),
        ] {
            assert_eq!(plain(text), told, "{text}");
        }
        let long = plain(&"palavra é ".repeat(60));
        assert!(long.ends_with('…') && long.chars().count() <= MAX_CHARS + 1);
        let failed = Left::Failed("the key was refused".to_owned()).said();
        assert_eq!(failed, "It could not go on: the key was refused");
    }

    #[test]
    fn the_panel_names_only_what_a_run_can_leave() {
        assert_eq!(
            Left::from_panel("asked", "Ship it?".to_owned()),
            Some(Left::Asked("Ship it?".to_owned()))
        );
        assert_eq!(Left::from_panel("stopped", String::new()), None);
    }
}
