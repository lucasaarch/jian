//! Threads and actions about an item of a connected service: the JSON
//! bodies of `POST|GET /v1/plugins/{plugin}/threads` and the actions routes.
//!
//! Which service is behind them is the plugin's to say: an item is a `kind` and an `id`, both the
//! plugin's own words and encoding, checked by the plugin. The gateway only bounds their length
//! and characters.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// `POST /v1/plugins/{plugin}/threads`: starts a thread with an agent about an item, linked both
/// ways.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct CreateItemThreadRequest {
    /// The account the item is read through.
    pub account_id: String,
    /// What the item is, in the plugin's words.
    pub kind: String,
    /// Which one it is, as the plugin encodes it.
    pub id: String,
    /// The agent the thread is with.
    pub agent_id: String,
    /// What the person asks of the agent, in their own words.
    #[serde(default)]
    pub note: Option<String>,
}

/// A thread and the item it is about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ItemThreadView {
    /// The thread.
    pub thread_id: String,
    /// The account.
    pub account_id: String,
    /// The agent it is with.
    pub agent_id: String,
    /// What the item is, in the plugin's words.
    pub kind: String,
    /// Which one it is, as the plugin encoded it when the thread started.
    pub id: String,
}

/// What `GET /v1/plugins/{plugin}/threads` answers: the threads of one item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ItemThreadsView {
    /// Oldest first.
    pub threads: Vec<ItemThreadView>,
}

/// One action a plugin offers: a button that sends something about an item to an agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ActionView {
    /// Its id, as the route takes it.
    pub id: String,
    /// What the button says.
    pub label: String,
    /// The kinds of item it applies to, in the plugin's words.
    pub item_kinds: Vec<String>,
    /// Whether the person must pick the agent it is sent to.
    pub needs_agent: bool,
}

/// What `GET /v1/plugins/{plugin}/actions` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ActionsView {
    /// The plugin's actions.
    pub actions: Vec<ActionView>,
}

/// The item an action is about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ActionItem {
    /// What it is, in the plugin's words.
    pub kind: String,
    /// Which one it is, as the plugin encodes it.
    pub id: String,
}

/// `POST /v1/plugins/{plugin}/actions/{action}`: sends something about an item to an agent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct RunActionRequest {
    /// The account the item is read through.
    pub account_id: String,
    /// The item.
    pub item: ActionItem,
    /// The agent it is sent to; required when the action needs one.
    #[serde(default)]
    pub agent_id: Option<String>,
    /// What else the person said, as the plugin reads it.
    #[serde(default)]
    #[ts(type = "unknown", optional)]
    pub params: Option<serde_json::Value>,
}

/// What `POST /v1/plugins/{plugin}/actions/{action}` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct RunActionView {
    /// `false` when it had been done already for this version of the item: nothing new was sent.
    pub sent: bool,
}
