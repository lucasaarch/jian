//! Runs: the record of each pass of the agent loop over a thread.
//!
//! The loop itself lives in `jian-runtime` and runs as a job; this is what it writes down as it
//! goes, so a person can read it and a worker that takes the job over knows where it stood. A
//! unique index allows one active run per thread and agent, whatever the number of workers.
//! The routes check that the thread is one the owner writes in first
//! ([`Database::can_use_thread`]).
//!
//! Time is injected as `now_ms` (Unix milliseconds), as in memories.

mod lifecycle;
mod steps;

use sqlx::AssertSqlSafe;

use crate::machines::iso;
use crate::threads::ThreadId;
use crate::tokens::random_id;
use crate::{AgentId, StoreError};

/// Where a run is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunState {
    /// Waiting for a worker.
    Queued,
    /// A worker is on it.
    Running,
    /// Paused on a call that has no answer yet (a subagent's report), holding no worker. Agents
    /// are bots: no run waits for a person to allow a tool.
    Waiting,
    /// Ended with an answer.
    Done,
    /// Ended on an error.
    Failed,
    /// A person stopped it.
    Stopped,
}

impl RunState {
    /// The name in the database and on the wire.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Waiting => "waiting",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
        }
    }

    /// The state written as [`as_str`](Self::as_str) says it.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        [
            Self::Queued,
            Self::Running,
            Self::Waiting,
            Self::Done,
            Self::Failed,
            Self::Stopped,
        ]
        .into_iter()
        .find(|state| state.as_str() == text)
    }

    /// The run has ended and will not change again.
    #[must_use]
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Stopped)
    }
}

/// Why a run exists.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunOrigin {
    /// A person wrote to the agent.
    Message,
    /// An objective is still open.
    Continue,
    /// Another run handed it a brief.
    Subagent,
    /// The agent's inbox woke it.
    Wake,
    /// A schedule a person made fired: authorised work, not proactivity. It has every tool in
    /// any proactivity mode and spends none of the proactive budget.
    Schedule,
    /// Someone the agent does not know wrote to it: the run has a few tools and none of them
    /// reaches data.
    Stranger,
}

impl RunOrigin {
    /// The name in the database.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Message => "message",
            Self::Continue => "continue",
            Self::Subagent => "subagent",
            Self::Wake => "wake",
            Self::Schedule => "schedule",
            Self::Stranger => "stranger",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        [
            Self::Message,
            Self::Continue,
            Self::Subagent,
            Self::Wake,
            Self::Schedule,
            Self::Stranger,
        ]
        .into_iter()
        .find(|origin| origin.as_str() == text)
    }
}

/// One run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Run {
    /// Its id.
    pub id: String,
    /// Order of creation.
    pub seq: i64,
    /// The thread it works in.
    pub thread: ThreadId,
    /// The agent that runs.
    pub agent: AgentId,
    /// The message that started it.
    pub trigger_seq: i64,
    /// The newest message it has read.
    pub seen_seq: i64,
    /// Where it is.
    pub state: RunState,
    /// Model calls made so far.
    pub steps: i64,
    /// Tokens of those calls, all four kinds summed.
    pub tokens: i64,
    /// Whether it woke a machine.
    pub used_machine: bool,
    /// For how long the machine was awake, in milliseconds.
    pub machine_ms: i64,
    /// Why it failed.
    pub error: Option<String>,
    /// A stop was asked for.
    pub stop_requested: bool,
    /// Why it exists.
    pub origin: RunOrigin,
    /// Where it paused, as JSON text, while it waits on a call and no worker holds it. The
    /// runtime writes and reads it; its `callId` names the call that waits.
    pub resume: Option<String>,
    /// When it was made.
    pub created_at: String,
    /// When it last changed.
    pub updated_at: String,
    /// When it ended.
    pub finished_at: Option<String>,
}

#[derive(sqlx::FromRow)]
pub(crate) struct RunRow {
    id: String,
    seq: i64,
    thread_id: String,
    agent_id: String,
    trigger_seq: i64,
    seen_seq: i64,
    state: String,
    steps: i32,
    tokens: i64,
    used_machine: bool,
    machine_ms: i64,
    error: Option<String>,
    stop_requested: bool,
    origin: String,
    resume: Option<String>,
    created_at: String,
    updated_at: String,
    finished_at: Option<String>,
}

pub(crate) const RUN_COLUMNS: &str = concat!(
    "id, seq, thread_id, agent_id, trigger_seq, seen_seq, state, steps, tokens, \
     used_machine, machine_ms, error, stop_requested, origin, resume::text AS resume, ",
    iso!("created_at"),
    " AS created_at, ",
    iso!("updated_at"),
    " AS updated_at, ",
    iso!("finished_at"),
    " AS finished_at"
);

impl TryFrom<RunRow> for Run {
    type Error = StoreError;

    fn try_from(row: RunRow) -> Result<Self, StoreError> {
        Ok(Self {
            state: RunState::parse(&row.state)
                .ok_or(StoreError::InvalidWorkspace("a stored run has no state"))?,
            id: row.id,
            seq: row.seq,
            thread: ThreadId::new(row.thread_id),
            agent: AgentId::new(row.agent_id),
            trigger_seq: row.trigger_seq,
            seen_seq: row.seen_seq,
            steps: i64::from(row.steps),
            tokens: row.tokens,
            used_machine: row.used_machine,
            machine_ms: row.machine_ms,
            error: row.error,
            stop_requested: row.stop_requested,
            origin: RunOrigin::parse(&row.origin)
                .ok_or(StoreError::InvalidWorkspace("a stored run has no origin"))?,
            resume: row.resume,
            created_at: row.created_at,
            updated_at: row.updated_at,
            finished_at: row.finished_at,
        })
    }
}

/// The states in which a run still counts as the thread's active one.
/// The most runs [`Database::current_runs`](crate::Database::current_runs) returns.
pub const MAX_CURRENT_RUNS: i64 = 200;
pub(crate) const ACTIVE: &str = "('queued', 'running', 'waiting')";
/// The channel a stop is notified on; the payload is the run's id.
pub(crate) const STOP_CHANNEL: &str = "jian_run_stop";

/// The longest reason or error kept, in characters.
const MAX_REASON: usize = 500;

fn clip(text: &str) -> String {
    text.chars().take(MAX_REASON).collect()
}

const START: &str = "start a run";

/// Makes the run, or finds the active one, in the caller's transaction.
async fn begin_run(
    tx: &mut sqlx::PgConnection,
    thread: &ThreadId,
    agent: &AgentId,
    trigger_seq: i64,
    origin: RunOrigin,
) -> Result<(RunRow, bool), StoreError> {
    let id = random_id("run_")?;
    let made: Option<RunRow> = sqlx::query_as(AssertSqlSafe(format!(
        "INSERT INTO runs (id, thread_id, agent_id, trigger_seq, seen_seq, origin) \
         VALUES ($1, $2, $3, $4, $4, $5) \
         ON CONFLICT (thread_id, agent_id) WHERE state IN {ACTIVE} DO NOTHING \
         RETURNING {RUN_COLUMNS}"
    )))
    .bind(&id)
    .bind(thread.as_str())
    .bind(agent.as_str())
    .bind(trigger_seq)
    .bind(origin.as_str())
    .fetch_optional(&mut *tx)
    .await
    .map_err(StoreError::query(START))?;
    let (row, created) = if let Some(row) = made {
        (row, true)
    } else {
        let row: RunRow = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {RUN_COLUMNS} FROM runs \
             WHERE thread_id = $1 AND agent_id = $2 AND state IN {ACTIVE}"
        )))
        .bind(thread.as_str())
        .bind(agent.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(START))?;
        (row, false)
    };
    if origin == RunOrigin::Message {
        // A person is talking to the agent: a stalled objective gets its tries back.
        sqlx::query(
            "UPDATE objectives SET idle_runs = 0 \
             WHERE thread_id = $1 AND agent_id = $2 AND state = 'open'",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(START))?;
    }
    Ok((row, created))
}
