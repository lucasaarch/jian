//! What the gateway asks of a plugin about an item of its service: how a message names it, and the
//! actions a person can send to an agent about it. Ids only: never a title or text a stranger
//! wrote.

use serde_json::Value;

use crate::account::AgentId;
use crate::host::ItemRef;

/// What the plugin says of an item it accepts: made from the request alone, so nothing a
/// stranger wrote can be in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ItemInfo {
    /// How the first message of a thread names it (`task 7 of the team`).
    pub label: String,
    /// Where a person reads it.
    pub url: String,
}

/// One thing a person can send to an agent from a button, about an item of the service (review a
/// item, start a task). The plugin declares them; the gateway lists and validates them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActionDef {
    /// The plugin's id for it (`review`): lowercase letters, digits and `_`.
    pub id: String,
    /// What the button says.
    pub label: String,
    /// The kinds of item it applies to, in the plugin's words.
    pub item_kinds: Vec<String>,
    /// Whether a person must pick the agent it is sent to.
    pub needs_agent: bool,
    /// Whether the host opens a thread with the agent about the item (or reuses the one already
    /// linked) and delivers what the action sends into it, so later news of the item reaches that
    /// agent. Needs an agent, and an item the plugin's [`item`](crate::Plugin::item) accepts.
    pub opens_thread: bool,
}

/// A person pressed an action's button.
#[derive(Clone, Debug, PartialEq)]
pub struct ActionRequest {
    /// The action's id, one of [`Plugin::actions`](crate::Plugin::actions).
    pub action: String,
    /// The item it is about, of a kind the action applies to.
    pub item: ItemRef,
    /// The agent it is sent to. Set when [`ActionDef::needs_agent`]; the host has checked that it
    /// reaches the account.
    pub agent: Option<AgentId>,
    /// What else the person said, as the plugin reads it.
    pub params: Value,
}

/// What running an action did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ActionOutcome {
    /// `false` when this had been done already for this version of the item (a claim was held):
    /// nothing new was sent.
    pub sent: bool,
}
