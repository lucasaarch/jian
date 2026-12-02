//! The agent's event box and its budget: what reaches an agent without a person asking, and how
//! much of it may cost a model call or a run.
//!
//! The box is `agent_inbox`. Proactivity is not only events: every so often an agent's round
//! (see [`crate::rounds`], kind `round`, no thread) is a row of it too, and `pending_events`
//! returns it with the rest, so the wake handles it with the same mode and budget.
//! Schedule firings are rows of it too but are NOT events of the wake:
//! a schedule is authorised work, so the wake never reads them (`schedule_runs` dispatches
//! them straight to a run). An event has a kind, an optional thread it is about, a JSON payload under [`MAX_EVENT_PAYLOAD_BYTES`], the time it counts from
//! (`available_ms`, which a `wake_later` sets in the future) and, once a wake took it, the time it
//! was consumed. A source's own key makes a second delivery one row. Events are written in three
//! ways: a group message that does not cite an agent writes one for it in the same transaction as
//! the message ([`record_message_events`]); the runtime writes the others through
//! [`Database::add_event`]; a webhook of the home goes through the same call.
//!
//! The budget is per agent and per day, sliding: the wakes and the runs a wake started in the
//! last [`BUDGET_WINDOW_MS`]. A limit is the agent's own (`agent_config`) or the default here.
//! The agent's [`Proactivity`] mode says what a wake may do at all.
//! Every time is a Unix-millisecond argument, so the job that wakes an agent and its tests read
//! one clock.
//!
//! Like the other calls a run makes, these take no caller: the routes check the agent or the
//! thread is the home's first.

mod budget;
mod inbox;
pub(crate) use inbox::record_message_events;

use serde_json::Value;

use crate::machines::iso;
use crate::rounds::DEFAULT_ROUND_EVERY_HOURS;
use crate::threads::ThreadId;
use crate::{AgentId, StoreError};

/// The largest payload an event may have, in bytes of its JSON text. The table allows more, for
/// what a schedule carries; a webhook or a tool is held to this.
pub const MAX_EVENT_PAYLOAD_BYTES: usize = 32 * 1024;
/// The most wakes an agent gets per day when its config says nothing. Each costs one short
/// model call.
pub const DEFAULT_WAKES_PER_DAY: i32 = 24;
/// The most runs a wake may start for an agent per day when its config says nothing.
pub const DEFAULT_PROACTIVE_RUNS_PER_DAY: i32 = 3;
/// The most an agent's config may allow per day, for either limit.
pub const MAX_BUDGET_PER_DAY: i32 = 1000;
/// The length of the budget's window: one day, in milliseconds.
pub const BUDGET_WINDOW_MS: i64 = 24 * 60 * 60 * 1000;
/// The most `wake_later` events an agent may have waiting.
pub const MAX_PENDING_LATER: i64 = 10;

/// A group message that did not cite the agent.
pub const MESSAGE_EVENT: &str = "message";
/// A run of the agent's ended `failed`.
pub const RUN_FAILED_EVENT: &str = "run.failed";
/// The agent asked to be woken at a time.
pub const WAKE_LATER_EVENT: &str = "wake_later";
/// A webhook of the home.
pub const EXTERNAL_EVENT: &str = "external";

/// The longest event kind, in bytes.
const MAX_KIND_BYTES: usize = 64;
/// The longest dedupe key, in bytes.
const MAX_KEY_BYTES: usize = 200;
/// How much of a message an event keeps, in characters. The run reads the thread for the rest.
const MESSAGE_EXCERPT_CHARS: usize = 500;
/// How long spent budget rows are kept, in windows.
const KEEP_WINDOWS: i64 = 3;

/// What the budget counts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BudgetKind {
    /// A wake: one short model call that decides.
    Wake,
    /// A run a wake started.
    Run,
}

impl BudgetKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Wake => "wake",
            Self::Run => "run",
        }
    }
}

/// What an agent may do when something wakes it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Proactivity {
    /// Nothing: events wait in its box, and no wake costs a model call.
    Off,
    /// It may look and say what it would do, never change anything: a wake run has only the
    /// tools that read. The default.
    #[default]
    Suggest,
    /// A wake run has every tool, as a run a person started.
    Act,
}

impl Proactivity {
    /// The name in the database and the API.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Suggest => "suggest",
            Self::Act => "act",
        }
    }

    fn parse(text: &str) -> Result<Self, StoreError> {
        match text {
            "off" => Ok(Self::Off),
            "suggest" => Ok(Self::Suggest),
            "act" => Ok(Self::Act),
            _ => Err(StoreError::InvalidWorkspace("unknown proactivity mode")),
        }
    }
}

/// An agent's own limits per day. `None` is the default.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BudgetLimits {
    /// Wakes per day.
    pub wakes: Option<i32>,
    /// Runs started by wakes per day.
    pub runs: Option<i32>,
}

impl BudgetLimits {
    /// The wakes per day that count: the agent's, or [`DEFAULT_WAKES_PER_DAY`].
    #[must_use]
    pub fn wakes_per_day(self) -> i32 {
        self.wakes.unwrap_or(DEFAULT_WAKES_PER_DAY)
    }

    /// The proactive runs per day that count: the agent's, or [`DEFAULT_PROACTIVE_RUNS_PER_DAY`].
    #[must_use]
    pub fn runs_per_day(self) -> i32 {
        self.runs.unwrap_or(DEFAULT_PROACTIVE_RUNS_PER_DAY)
    }
}

/// How much an agent may do on its own: the mode, the budget and how often it makes its round.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ProactivityConfig {
    /// What a wake may do.
    pub mode: Proactivity,
    /// How often.
    pub limits: BudgetLimits,
    /// Hours between the agent's rounds, 1 to [`MAX_ROUND_EVERY_HOURS`](crate::rounds::MAX_ROUND_EVERY_HOURS); 0 is never and `None`
    /// is [`DEFAULT_ROUND_EVERY_HOURS`].
    pub round_every_hours: Option<i32>,
}

impl ProactivityConfig {
    /// The hours between rounds that count: the agent's, or the default. 0 is never.
    #[must_use]
    pub fn round_hours(self) -> i32 {
        self.round_every_hours.unwrap_or(DEFAULT_ROUND_EVERY_HOURS)
    }
}

/// Where a thread stands for a wake that would start a run in it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    /// The agent is in the thread and has no run there.
    Free,
    /// The agent has a run in the thread that has not ended: no second one is opened.
    Busy,
    /// The agent is not in the thread (any more).
    NotInThread,
}

/// An event to write.
#[derive(Clone, Debug)]
pub struct NewEvent {
    /// What it is: 1 to 64 bytes (`message`, `external`, a plugin's own name).
    pub kind: String,
    /// The thread it is about; the agent must be in it.
    pub thread: Option<ThreadId>,
    /// Its content, a JSON object under [`MAX_EVENT_PAYLOAD_BYTES`].
    pub payload: Value,
    /// The time it counts from, Unix milliseconds.
    pub available_ms: i64,
    /// The source's own id for it: the same key twice is one event.
    pub key: Option<String>,
}

/// One event of an agent's box.
#[derive(Clone, Debug, PartialEq)]
pub struct AgentEvent {
    /// Its id.
    pub id: String,
    /// Order of arrival.
    pub seq: i64,
    /// The agent it is for.
    pub agent: AgentId,
    /// What it is.
    pub kind: String,
    /// The thread it is about.
    pub thread: Option<ThreadId>,
    /// Its content.
    pub payload: Value,
    /// The time it counts from, Unix milliseconds.
    pub available_ms: i64,
    /// When it was received, ISO 8601.
    pub received_at: String,
    /// When a wake took it, ISO 8601.
    pub consumed_at: Option<String>,
}

#[derive(sqlx::FromRow)]
struct EventRow {
    id: String,
    seq: i64,
    agent_id: String,
    kind: String,
    thread_id: Option<String>,
    payload: String,
    available_ms: i64,
    received_at: String,
    consumed_at: Option<String>,
}

const EVENT_COLUMNS: &str = concat!(
    "id, seq, agent_id, kind, thread_id, payload::text AS payload, available_ms, ",
    iso!("created_at"),
    " AS received_at, ",
    iso!("consumed_at"),
    " AS consumed_at"
);

impl TryFrom<EventRow> for AgentEvent {
    type Error = StoreError;

    fn try_from(row: EventRow) -> Result<Self, StoreError> {
        Ok(Self {
            id: row.id,
            seq: row.seq,
            agent: AgentId::new(row.agent_id),
            kind: row.kind,
            thread: row.thread_id.map(ThreadId::new),
            payload: serde_json::from_str(&row.payload).map_err(|_| {
                StoreError::InvalidWorkspace("a stored event has an unreadable payload")
            })?,
            available_ms: row.available_ms,
            received_at: row.received_at,
            consumed_at: row.consumed_at,
        })
    }
}

fn plain_key(key: Option<&String>) -> Result<Option<&str>, StoreError> {
    match key {
        Some(key) if key.is_empty() || key.len() > MAX_KEY_BYTES => Err(
            StoreError::InvalidWorkspace("an event key is 1 to 200 bytes"),
        ),
        other => Ok(other.map(String::as_str)),
    }
}
