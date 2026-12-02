//! Subagents: threads an agent opens for one of its runs, each with a brief and a run of its own,
//! and the report that goes back to the thread that asked.
//!
//! A child thread is an ordinary thread of the home with the same agent, and the brief is its
//! first message. The row of `subagents` ties it to the parent's run and tool call and keeps its
//! state and its report. The thread, the brief, the child's run and the row are written in one
//! transaction, so a spawn is all or nothing; the caller queues the run's job afterwards, and may
//! queue it again.
//!
//! The routes check that the thread is one the owner writes in first
//! ([`Database::can_use_thread`]).

mod queries;
mod spawn;

use crate::machines::iso;
use crate::threads::ThreadId;
use crate::{AgentId, StoreError};

/// Where a subagent is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubagentState {
    /// Its run has not ended.
    Running,
    /// Its run answered.
    Done,
    /// Its run failed.
    Failed,
    /// Its run was stopped.
    Stopped,
}

impl SubagentState {
    /// The name in the database and on the wire.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        [Self::Running, Self::Done, Self::Failed, Self::Stopped]
            .into_iter()
            .find(|state| state.as_str() == text)
    }
}

/// How much model a subagent's work needs, as the agent that hands it on says. None is more than
/// the agent's own model.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum SubagentTier {
    /// A lookup, a summary, one file.
    Light,
    /// A bounded change.
    Standard,
    /// Hard or risky work: the agent's own model.
    Deep,
}

impl SubagentTier {
    /// Every one, least first.
    pub const ALL: [Self; 3] = [Self::Light, Self::Standard, Self::Deep];

    /// The name in the database, on the wire and to the model.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Standard => "standard",
            Self::Deep => "deep",
        }
    }

    /// The tier called `text`.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|tier| tier.as_str() == text)
    }
}

/// One subagent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Subagent {
    /// The thread it works in.
    pub child_thread: ThreadId,
    /// The thread that asked for it.
    pub parent_thread: ThreadId,
    /// The run that asked.
    pub parent_run: String,
    /// The tool call of that run that asked.
    pub parent_call: String,
    /// The run that works on the brief.
    pub child_run: String,
    /// The agent, the same as the parent's.
    pub agent: AgentId,
    /// What it was asked to do.
    pub brief: String,
    /// 1 for a child of an ordinary thread, 2 for a child of a child.
    pub depth: i32,
    /// Whether the parent run waits for it.
    pub wait: bool,
    /// How much model it was given.
    pub tier: SubagentTier,
    /// Where it is.
    pub state: SubagentState,
    /// What goes back to the parent, once it has ended.
    pub report: Option<String>,
    /// When it was made.
    pub created_at: String,
    /// When it ended.
    pub finished_at: Option<String>,
}

/// A subagent to start.
pub struct NewSubagent<'a> {
    /// The thread of the run that asks.
    pub parent_thread: &'a ThreadId,
    /// The run that asks.
    pub parent_run: &'a str,
    /// The tool call that asks.
    pub parent_call: &'a str,
    /// The agent that asks and that works on the brief.
    pub agent: &'a AgentId,
    /// What to do.
    pub brief: &'a str,
    /// Whether the parent run waits for the report.
    pub wait: bool,
    /// How much model the work needs.
    pub tier: SubagentTier,
}

/// How many subagents a run may have, checked when one is started.
#[derive(Clone, Copy, Debug)]
pub struct SubagentLimits {
    /// The deepest a subagent may sit: a parent at this depth may not start one.
    pub max_depth: i32,
    /// The most subagents of one parent run that may be running at once.
    pub max_running: i64,
}

/// What starting a subagent came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Spawn {
    /// A new one.
    Made(Subagent),
    /// The call had one already: it is not started twice.
    Existing(Subagent),
    /// The parent is already as deep as allowed.
    TooDeep,
    /// The parent run has the most it may have running.
    TooMany,
}

#[derive(sqlx::FromRow)]
struct Row {
    child_thread: String,
    parent_thread: String,
    parent_run: String,
    parent_call: String,
    child_run: String,
    agent_id: String,
    brief: String,
    depth: i32,
    wait: bool,
    tier: String,
    state: String,
    report: Option<String>,
    created_at: String,
    finished_at: Option<String>,
}

const COLUMNS: &str = concat!(
    "child_thread, parent_thread, parent_run, parent_call, child_run, agent_id, brief, depth, \
     wait, tier, state, report, ",
    iso!("created_at"),
    " AS created_at, ",
    iso!("finished_at"),
    " AS finished_at"
);

impl TryFrom<Row> for Subagent {
    type Error = StoreError;

    fn try_from(row: Row) -> Result<Self, StoreError> {
        Ok(Self {
            state: SubagentState::parse(&row.state).ok_or(StoreError::InvalidWorkspace(
                "a stored subagent has no state",
            ))?,
            child_thread: ThreadId::new(row.child_thread),
            parent_thread: ThreadId::new(row.parent_thread),
            parent_run: row.parent_run,
            parent_call: row.parent_call,
            child_run: row.child_run,
            agent: AgentId::new(row.agent_id),
            brief: row.brief,
            depth: row.depth,
            wait: row.wait,
            tier: SubagentTier::parse(&row.tier).ok_or(StoreError::InvalidWorkspace(
                "a stored subagent has no tier",
            ))?,
            report: row.report,
            created_at: row.created_at,
            finished_at: row.finished_at,
        })
    }
}

/// The most characters of a child thread's title.
const TITLE_CHARS: usize = 60;

fn title(brief: &str) -> String {
    let line: String = brief
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(TITLE_CHARS)
        .collect();
    format!("Subagent: {}", line.trim())
}
