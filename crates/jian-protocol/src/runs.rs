//! Runs of an agent in a thread: the JSON bodies of `/v1/threads/{id}/runs*` and what a client
//! hears while a run works. [`wake`] and [`subagents`] hold the held wake-ups and the child runs.

pub mod subagents;
pub mod wake;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Where a run is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "snake_case")]
pub enum RunStateView {
    /// Waiting for a worker.
    Queued,
    /// A worker is on it.
    Running,
    /// Paused on a call that has no answer yet (a subagent's report), holding no worker.
    Waiting,
    /// Ended with an answer.
    Done,
    /// Ended on an error.
    Failed,
    /// A person stopped it.
    Stopped,
}

/// One run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct RunView {
    /// Its id.
    pub id: String,
    /// The thread it works in.
    pub thread_id: String,
    /// The agent that runs.
    pub agent_id: String,
    /// Where it is.
    pub state: RunStateView,
    /// Model calls made so far.
    #[ts(type = "number")]
    pub steps: i64,
    /// Tokens of those calls, counted against the monthly limit.
    #[ts(type = "number")]
    pub tokens: i64,
    /// Whether it woke a machine.
    pub used_machine: bool,
    /// For how long the machine was awake, in milliseconds.
    #[ts(type = "number")]
    pub machine_ms: i64,
    /// Why it failed.
    pub error: Option<String>,
    /// When it was made, UTC ISO 8601.
    pub created_at: String,
    /// When it last changed, UTC ISO 8601.
    pub updated_at: String,
    /// When it ended, UTC ISO 8601.
    pub finished_at: Option<String>,
}

/// What a run says as it goes, besides the messages it writes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct RunDelta {
    /// The run.
    pub run_id: String,
    /// The thread.
    pub thread_id: String,
    /// The text the model has just written. The message with it comes after, whole.
    pub text: String,
    /// The answer broke off and is written again: the text since the last message is taken back.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub restarted: bool,
}

/// What an agent is at in a thread, besides writing and using tools.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "snake_case")]
pub enum ActivityKind {
    /// It makes calls: what for is in `text`, in its own words.
    Doing,
    /// It is turning the conversation into a summary.
    Summarizing,
    /// The summary is written.
    Summarized,
    /// There was nothing to summarize.
    NothingToSummarize,
    /// The summary could not be written.
    NotSummarized,
    /// The model's provider did not answer: it waits, and asks again.
    Retrying,
    /// The provider answers again.
    Answering,
    /// The provider would not answer faster, so it goes on at the usual speed.
    StandardSpeed,
}

/// An agent began or ended something in a thread. Not kept: who was not there goes without it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentActivity {
    /// The agent.
    pub agent_id: String,
    /// The thread.
    pub thread_id: String,
    /// What.
    pub kind: ActivityKind,
    /// In its own words, when it says so.
    #[serde(default)]
    pub text: Option<String>,
}

/// What a run left for the person when it ended, for a host that tells it outside the panel
/// (the desktop's notices). The server decides which runs are worth telling, so a host does not
/// need to know a run's origin or its objective. Not kept: a host that was not there goes without
/// it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct RunLeft {
    /// The run that ended; a host tells each run once.
    pub run_id: String,
    /// The agent.
    pub agent_id: String,
    /// What the agent is called.
    pub name: String,
    /// The thread.
    pub thread_id: String,
    /// What it left.
    pub kind: RunLeftKind,
    /// What it said, the question it asks, or why it failed.
    pub text: String,
}

/// What a run that ended left.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "snake_case")]
pub enum RunLeftKind {
    /// What it said last.
    Said,
    /// The question it waits for the answer to.
    Asked,
    /// Why it could not go on.
    Failed,
}

/// `POST /v1/threads/{id}/runs`: asks an agent of the thread to answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct StartRunRequest {
    /// The agent that answers; it must be in the thread.
    pub agent_id: String,
    /// The message to answer, by its `seq`. Without it, the newest one. Several agents asked about
    /// one message each pass it, or a second would answer the first one's reply. `compact` ignores it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub answers_seq: Option<i64>,
}

/// `GET /v1/threads/{id}/runs`: the newest runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct RunsPage {
    /// The runs, newest first.
    pub items: Vec<RunView>,
}
