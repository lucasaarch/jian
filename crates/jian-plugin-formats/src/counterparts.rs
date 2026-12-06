//! The tools that Claude Code's and Codex's skills name, and the tools of Jian that stand for them.
//!
//! Jian registers no tool under another app's name. A run that carries plugin skills is told
//! instead which of its own tools stand for those names; the gateway builds that glossary from
//! [`COUNTERPARTS`], keeping only the Jian tools the run has, so the agent is never told of a tool
//! it lacks. This crate does not know the run.

use std::collections::BTreeSet;

/// A tool of another app and the tools of Jian that do its work.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Counterpart {
    /// The other app's tool name, as its skills write it.
    pub foreign: &'static str,
    /// Jian's tools for it, by their names in a run.
    pub jian: &'static [&'static str],
}

const BROWSER: &[&str] = &["browser_open", "browser_read"];

/// Every foreign tool Jian has a tool for. The names on the right are the runtime's
/// (`jian-runtime`'s code and subagent tools, `jian-server`'s browser tools).
pub const COUNTERPARTS: &[Counterpart] = &[
    Counterpart {
        foreign: "Bash",
        jian: &["shell"],
    },
    Counterpart {
        foreign: "shell",
        jian: &["shell"],
    },
    Counterpart {
        foreign: "Read",
        jian: &["read_file"],
    },
    Counterpart {
        foreign: "Write",
        jian: &["write_file"],
    },
    Counterpart {
        foreign: "Edit",
        jian: &["edit_file", "apply_patch"],
    },
    Counterpart {
        foreign: "MultiEdit",
        jian: &["edit_file", "apply_patch"],
    },
    Counterpart {
        foreign: "apply_patch",
        jian: &["apply_patch"],
    },
    Counterpart {
        foreign: "Glob",
        jian: &["find_files"],
    },
    Counterpart {
        foreign: "Grep",
        jian: &["search_files"],
    },
    Counterpart {
        foreign: "LS",
        jian: &["list_directory"],
    },
    Counterpart {
        foreign: "Task",
        jian: &["spawn_subagent"],
    },
    Counterpart {
        foreign: "Agent",
        jian: &["spawn_subagent"],
    },
    Counterpart {
        foreign: "WebFetch",
        jian: BROWSER,
    },
    Counterpart {
        foreign: "WebSearch",
        jian: BROWSER,
    },
];

/// Every foreign tool name a skill is checked for, with a counterpart or without. `TodoWrite` and
/// `update_plan` have none: Jian's `use_tools` batches calls and is not a todo list.
pub const FOREIGN_TOOLS: &[&str] = &[
    "Agent",
    "Bash",
    "BashOutput",
    "Edit",
    "ExitPlanMode",
    "Glob",
    "Grep",
    "KillShell",
    "LS",
    "MultiEdit",
    "NotebookEdit",
    "NotebookRead",
    "Read",
    "SlashCommand",
    "Task",
    "TodoWrite",
    "WebFetch",
    "WebSearch",
    "Write",
    "apply_patch",
    "shell",
    "update_plan",
];

/// The foreign tools `skill_text` names: as a whole word inside backticks, or in its frontmatter's
/// `allowed-tools`. Sorted and unique. A plain word ("Read the file") is not a mention.
pub fn mentions(skill_text: &str) -> Vec<String> {
    let mut found = BTreeSet::new();
    let mut take = |text: &str| {
        for word in text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')) {
            if let Some(name) = FOREIGN_TOOLS.iter().find(|name| **name == word) {
                found.insert((*name).to_owned());
            }
        }
    };
    // Every other piece between backticks is code, fenced blocks included.
    for code in skill_text.split('`').skip(1).step_by(2) {
        take(code);
    }
    take(&allowed_tools(skill_text));
    found.into_iter().collect()
}

/// Those of `mentions` that Jian has no tool for.
pub(crate) fn without_counterpart(mentions: &[String]) -> Vec<String> {
    mentions
        .iter()
        .filter(|name| COUNTERPARTS.iter().all(|c| c.foreign != name.as_str()))
        .cloned()
        .collect()
}

/// The frontmatter's `allowed-tools` value, inline (`Read, Grep` or `[Read, Grep]`) or a YAML list
/// on the lines below it.
fn allowed_tools(text: &str) -> String {
    let Some(rest) = text
        .strip_prefix("---\n")
        .or_else(|| text.strip_prefix("---\r\n"))
    else {
        return String::new();
    };
    let mut lines = rest.lines().take_while(|line| line.trim_end() != "---");
    let mut value = String::new();
    while let Some(line) = lines.next() {
        if let Some(inline) = line.strip_prefix("allowed-tools:") {
            value.push_str(inline);
            for item in lines.by_ref() {
                if !item.starts_with([' ', '\t', '-']) {
                    break;
                }
                value.push(' ');
                value.push_str(item);
            }
            break;
        }
    }
    value
}
