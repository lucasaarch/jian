//! Schedules: what an agent is to do later or on repeat, and the inbox where each firing lands.
//!
//! A schedule belongs to an AGENT, like its memories; who may touch it is decided where the agent
//! is (the routes check [`Database::agent`] first and answer 404 otherwise).
//!
//! # Firing
//!
//! Nothing here keeps time. A ticker finds [`due_schedules`] and enqueues one `schedule.fire` job
//! per `(schedule, due time)`; the job calls [`fire_schedule`], which locks the row and does
//! nothing unless `next_run_at` still equals the due time it was told. So a job that runs twice,
//! or two instances that both enqueue, write one inbox row (the table is also unique on
//! `(schedule_id, due_at)`). Firing writes the inbox row and moves `next_run_at` in one
//! transaction: a repeating schedule gets its next time **after now** (a gateway that was off
//! fires a missed schedule once, not once per missed time), a one-shot turns itself off.
//!
//! # A firing is authorised work
//!
//! A schedule was made by a person, so its firing is not proactivity: the inbox row is not read
//! by the wake. It is the queue from which `schedule_runs` opens a run with `origin = schedule`
//! (full tools in any mode, no proactive budget), in the schedule's thread or, without one, the
//! direct chat with whoever made it. `last_run_at` is the time of the last firing; `last_error`
//! says why a firing opened no run, or how its run ended.
//!
//! Time is injected as `now_ms` (Unix milliseconds), as in memories.
//!
//! [`due_schedules`]: Database::due_schedules
//! [`fire_schedule`]: Database::fire_schedule

mod crud;
mod firing;

use jian_core::{Cron, is_time_zone};

use crate::machines::iso;
use crate::threads::ThreadId;
use crate::tokens::subject_id;
use crate::{AgentId, StoreError};

subject_id! {
    /// A schedule of a tenant.
    ScheduleId,
}

/// The most schedules one agent has.
pub const MAX_SCHEDULES_PER_AGENT: i64 = 50;
/// The longest schedule name, in characters.
pub const MAX_SCHEDULE_NAME_CHARS: usize = 120;
/// The longest instruction, in characters.
pub const MAX_SCHEDULE_INSTRUCTION_CHARS: usize = 20_000;
/// The kind of inbox event a firing writes.
pub const SCHEDULE_EVENT: &str = "schedule";

/// When a schedule runs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum When {
    /// Once, at this Unix-millisecond time.
    Once(i64),
    /// On this 5-field cron expression, read in the schedule's time zone.
    Cron(String),
}

/// One schedule.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Schedule {
    /// Its id.
    pub id: ScheduleId,
    /// Order of creation, for paging.
    pub seq: i64,
    /// The agent it is for.
    pub agent_id: AgentId,
    /// The conversation it was made in, when it still exists.
    pub thread_id: Option<ThreadId>,
    /// What it is called.
    pub name: String,
    /// What the agent is to do.
    pub instruction: String,
    /// The time of a one-shot, as ISO 8601.
    pub run_at: Option<String>,
    /// The expression of a repeating one.
    pub cron: Option<String>,
    /// The IANA zone the cron is read in.
    pub time_zone: String,
    /// Whether it fires.
    pub enabled: bool,
    /// When it is next due, as ISO 8601; `None` once a one-shot has fired or when it is off.
    pub next_run_at: Option<String>,
    /// When it last fired, as ISO 8601.
    pub last_run_at: Option<String>,
    /// Why its last firing or its next time failed.
    pub last_error: Option<String>,
    /// When it was made, as ISO 8601.
    pub created_at: String,
}

/// What a new schedule says.
#[derive(Clone, Debug)]
pub struct NewSchedule {
    /// The name.
    pub name: String,
    /// What the agent is to do.
    pub instruction: String,
    /// When.
    pub when: When,
    /// The zone a cron is read in; `UTC` when left out.
    pub time_zone: Option<String>,
    /// The conversation it is made in; the caller has checked they see it.
    pub thread: Option<ThreadId>,
}

/// What to change; `None` leaves a field as it is.
#[derive(Clone, Debug, Default)]
pub struct SchedulePatch {
    /// A new name.
    pub name: Option<String>,
    /// A new instruction.
    pub instruction: Option<String>,
    /// Another time, counted from now. One that is off stays off; one that ran, and is over, is on
    /// again.
    pub when: Option<When>,
    /// Another zone for the cron to be read in.
    pub time_zone: Option<String>,
    /// Turn it on or off. Turning on a one-shot already past, or fired, is refused.
    pub enabled: Option<bool>,
}

/// What a firing did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fired {
    /// An event is in the agent's inbox.
    Yes,
    /// The schedule is gone, off or no longer due at that time: nothing was written.
    Stale,
}

/// A schedule due now, as the ticker reads it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Due {
    /// The schedule.
    pub id: ScheduleId,
    /// The time it was due, Unix milliseconds.
    pub due_ms: i64,
}

/// One thing in an agent's inbox.
#[derive(Clone, Debug, PartialEq)]
pub struct InboxEvent {
    /// Its id.
    pub id: String,
    /// Order of arrival, for paging.
    pub seq: i64,
    /// What it is (`schedule`).
    pub kind: String,
    /// Its content.
    pub payload: serde_json::Value,
    /// The schedule that made it, while it exists.
    pub schedule_id: Option<ScheduleId>,
    /// The time it was due, as ISO 8601.
    pub due_at: Option<String>,
    /// When it arrived, as ISO 8601.
    pub created_at: String,
    /// When the agent took it, as ISO 8601.
    pub consumed_at: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    seq: i64,
    agent_id: String,
    thread_id: Option<String>,
    name: String,
    instruction: String,
    run_at: Option<String>,
    cron: Option<String>,
    time_zone: String,
    enabled: bool,
    next_run_at: Option<String>,
    last_run_at: Option<String>,
    last_error: Option<String>,
    created_at: String,
}

impl From<Row> for Schedule {
    fn from(row: Row) -> Self {
        Self {
            id: ScheduleId::new(row.id),
            seq: row.seq,
            agent_id: AgentId::new(row.agent_id),
            thread_id: row.thread_id.map(ThreadId::new),
            name: row.name,
            instruction: row.instruction,
            run_at: row.run_at,
            cron: row.cron,
            time_zone: row.time_zone,
            enabled: row.enabled,
            next_run_at: row.next_run_at,
            last_run_at: row.last_run_at,
            last_error: row.last_error,
            created_at: row.created_at,
        }
    }
}

const COLUMNS: &str = concat!(
    "s.id, s.seq, s.agent_id, s.thread_id, s.name, s.instruction, ",
    iso!("s.run_at"),
    " AS run_at, s.cron, s.time_zone, s.enabled, ",
    iso!("s.next_run_at"),
    " AS next_run_at, ",
    iso!("s.last_run_at"),
    " AS last_run_at, s.last_error, ",
    iso!("s.created_at"),
    " AS created_at"
);

fn text_of(text: &str, max: usize, what: &'static str) -> Result<String, StoreError> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > max {
        return Err(StoreError::InvalidWorkspace(what));
    }
    Ok(text.to_owned())
}

fn name_of(text: &str) -> Result<String, StoreError> {
    text_of(
        text,
        MAX_SCHEDULE_NAME_CHARS,
        "a schedule's name is 1 to 120 characters",
    )
}

fn instruction_of(text: &str) -> Result<String, StoreError> {
    text_of(
        text,
        MAX_SCHEDULE_INSTRUCTION_CHARS,
        "a schedule's instruction is 1 to 20000 characters",
    )
}

/// The next time a repeating schedule is due after `after_ms`, or the reason it cannot be.
fn next_of(cron: &str, zone: &str, after_ms: i64) -> Result<Option<i64>, StoreError> {
    Cron::parse(cron)
        .and_then(|c| c.next_after(zone, after_ms))
        .map_err(|_| StoreError::InvalidWorkspace("that cron expression cannot be scheduled"))
}

/// A [`When`] as it is kept.
struct Timing {
    run_at: Option<i64>,
    cron: Option<String>,
    /// When it is first due.
    next: i64,
}

fn timing(when: &When, zone: &str, now_ms: i64) -> Result<Timing, StoreError> {
    if !is_time_zone(zone) {
        return Err(StoreError::InvalidWorkspace("that is not a time zone"));
    }
    match when {
        When::Once(at_ms) if *at_ms > now_ms => Ok(Timing {
            run_at: Some(*at_ms),
            cron: None,
            next: *at_ms,
        }),
        When::Once(_) => Err(StoreError::InvalidWorkspace(
            "a one-shot schedule must be in the future",
        )),
        When::Cron(text) => {
            let next = next_of(text, zone, now_ms)?.ok_or(StoreError::InvalidWorkspace(
                "that cron expression never fires",
            ))?;
            Ok(Timing {
                run_at: None,
                cron: Some(text.trim().to_owned()),
                next,
            })
        }
    }
}

/// What firing reads of a schedule: agent, name, instruction, cron, zone, enabled, next time,
/// thread.
type FireRow = (
    String,
    String,
    String,
    Option<String>,
    String,
    bool,
    Option<i64>,
    Option<String>,
);
