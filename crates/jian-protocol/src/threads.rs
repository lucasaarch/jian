//! Agents, threads and messages: the JSON bodies of `/v1/agents*` and `/v1/threads*`, and what the threads topic of the client socket carries.
//!
//! Lists are pages with a `nextCursor`. Agents are listed oldest first; threads newest first
//! (the cursor is the last thread's number, pass it back for older ones); messages come oldest
//! first within a page, and `before` or `after` (a message's `seq`) says which way to read from
//! it. A message is a list of typed parts: text, the files someone attached, and what an agent's
//! tools were given and returned.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::runs::RunView;

/// One agent of the home.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentSummary {
    /// The agent's id.
    pub id: String,
    /// What it is called.
    pub name: String,
    /// What it is for.
    pub description: String,
    /// A picture, as an address or a small data URL, or a bot the panel draws (`bot:` and its
    /// parts as a query string). The gateway keeps it as it came.
    pub avatar: Option<String>,
    /// What it was made to be, as `CreateAgentRequest` names it; it never changes. `null` for one
    /// made without a role.
    pub role: Option<String>,
    /// What is asked of it, over its role. Never `null` since a home has one person.
    pub instructions: Option<String>,
    /// It was put away. A put-away agent is not listed.
    pub archived: bool,
    /// When it was made, UTC ISO 8601.
    pub created_at: String,
    /// When it last changed, UTC ISO 8601.
    pub updated_at: String,
}

/// `GET /v1/agents`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentsPage {
    /// The home's agents, oldest first.
    pub items: Vec<AgentSummary>,
    /// Pass it as `cursor` for the next page; `null` on the last.
    pub next_cursor: Option<String>,
}

/// `POST /v1/agents`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct CreateAgentRequest {
    /// What to call it, 1 to 80 characters.
    pub name: String,
    /// What it is for.
    #[serde(default)]
    pub description: Option<String>,
    /// What it is, for good: `personal-assistant`, `developer`, `research-partner`,
    /// `creative-partner`, `writing-partner`, `project-planner` or `learning-companion`.
    #[serde(default)]
    pub role: Option<String>,
    /// What is asked of it, over its role.
    #[serde(default)]
    pub instructions: Option<String>,
    /// A picture.
    #[serde(default)]
    pub avatar: Option<String>,
}

/// `PATCH /v1/agents/{id}`: what is missing stays as it was. An agent's role cannot change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct UpdateAgentRequest {
    /// A new name.
    #[serde(default)]
    pub name: Option<String>,
    /// A new description.
    #[serde(default)]
    pub description: Option<String>,
    /// New instructions.
    #[serde(default)]
    pub instructions: Option<String>,
    /// A new picture; an empty text removes it.
    #[serde(default)]
    pub avatar: Option<String>,
}

/// Where a channel thread comes from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ThreadOrigin {
    /// The agent the channel belongs to.
    pub agent_id: String,
    /// The channel's registered name, or `email`.
    pub channel: String,
    /// The id the channel gives the chat.
    pub external_id: String,
}

/// One thread.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    /// The thread's id.
    pub id: String,
    /// Its place in the workspace's threads; a thread started later has a larger one.
    #[ts(type = "number")]
    pub seq: i64,
    /// `dm`, `group` or `channel`.
    pub kind: String,
    /// A title, when it has one.
    pub title: Option<String>,
    /// Where a channel thread comes from.
    pub origin: Option<ThreadOrigin>,
    /// When it was made, UTC ISO 8601.
    pub created_at: String,
    /// When its last message was written.
    pub last_message_at: Option<String>,
    /// The thread that asked for it, when it is a subagent's.
    pub parent_thread_id: Option<String>,
    /// The ids of the agents in it, in the order they joined.
    pub agents: Vec<String>,
    /// `true` once a group was put away; only the event that tells of it says so, since no read
    /// finds it after. Left out otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub archived: Option<bool>,
}

/// `GET /v1/threads` and `GET /v1/agents/{id}/threads`: the home's threads, newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ThreadsPage {
    /// The threads.
    pub items: Vec<ThreadSummary>,
    /// Pass it as `cursor` for older ones; `null` on the last page.
    pub next_cursor: Option<String>,
}

/// `POST /v1/threads`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct CreateThreadRequest {
    /// `dm` (the owner and one agent) or `group` (the owner and one or more agents).
    pub kind: String,
    /// A title.
    #[serde(default)]
    pub title: Option<String>,
    /// The agents' ids.
    #[serde(default)]
    pub agents: Vec<String>,
}

/// `PATCH /v1/threads/{id}`: a group's new name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct RenameThreadRequest {
    /// The name; never empty.
    pub title: String,
}

/// `POST /v1/threads/{id}/agents`: an agent joins a group.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AddThreadAgentRequest {
    /// The agent's id.
    pub agent_id: String,
}

/// One part of a message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum MessagePartView {
    /// Plain text.
    Text {
        /// The text.
        text: String,
    },
    /// A tool an agent called. Written by a run; it cannot be sent.
    ToolCall {
        /// The id the model gave the call.
        id: String,
        /// The tool's name.
        name: String,
        /// The arguments, as JSON text.
        input: String,
    },
    /// What a tool call returned, cut at 32 KiB. Written by a run; it cannot be sent.
    ToolResult {
        /// The id of the call it answers.
        id: String,
        /// What the tool printed, or why it failed.
        text: String,
        /// The call failed or was refused.
        is_error: bool,
        /// How long it took, in milliseconds; `null` where that was not counted.
        #[serde(default)]
        #[ts(type = "number | null")]
        ms: Option<u64>,
    },
    /// A file someone attached, read at `GET /v1/threads/{id}/attachments/{attachmentId}`. A
    /// message is given its files by `PostMessageRequest.attachments`, not by this part.
    File {
        /// The file's id.
        id: String,
        /// The name it was given.
        name: String,
        /// Its media type.
        mime: String,
        /// How many bytes it has.
        #[ts(type = "number")]
        size: u64,
        /// What the gateway found it to be: `image`, `text` or `other`.
        kind: String,
    },
    /// Something of the old Jian that has no part yet, kept as it was. Read only: it cannot be
    /// sent.
    Legacy {
        /// What it was.
        kind: String,
        /// It, as JSON text.
        json: String,
    },
}

/// Who wrote a message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AuthorView {
    /// `member` (the home's owner), `agent`, `external` or `system`.
    pub kind: String,
    /// The agent id or the channel's id; `null` for the owner and `system`.
    pub id: Option<String>,
    /// The name a channel showed, for `external`.
    pub label: Option<String>,
}

/// One message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    /// The message's id.
    pub id: String,
    /// Its thread.
    pub thread_id: String,
    /// Its place in the thread, from 1, with no gap.
    #[ts(type = "number")]
    pub seq: i64,
    /// Who wrote it.
    pub author: AuthorView,
    /// What it says. Empty when it was deleted.
    pub parts: Vec<MessagePartView>,
    /// The message it answers.
    pub reply_to: Option<String>,
    /// The key its writer gave it.
    pub client_key: Option<String>,
    /// When it was written, UTC ISO 8601.
    pub created_at: String,
    /// When it was last edited.
    pub edited_at: Option<String>,
    /// It was deleted; its place stays.
    pub deleted: bool,
}

/// `GET /v1/threads/{id}/messages`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct MessagesPage {
    /// The messages, oldest first.
    pub items: Vec<MessageView>,
    /// For a read of the newest or `before`: pass it as `before` for older ones. For `after`:
    /// pass it as `after` for newer ones. `null` when there are no more that way.
    pub next_cursor: Option<String>,
}

/// `POST /v1/threads/{id}/messages`. Answers 201 with the message, or 200 with the earlier one
/// when `clientKey` was already used by the caller in this thread.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PostMessageRequest {
    /// What it says: text parts, at most 64 and 64 KiB of text in all. It may be empty when there
    /// are files.
    pub parts: Vec<MessagePartView>,
    /// The ids of the files it has, at most 10, each sent by the caller to this thread and in no
    /// message yet.
    #[serde(default)]
    pub attachments: Vec<String>,
    /// A message of the same thread it answers.
    #[serde(default)]
    pub reply_to: Option<String>,
    /// Makes sending it twice one message. Up to 200 bytes.
    #[serde(default)]
    pub client_key: Option<String>,
    /// An agent of the thread to answer it, as `POST /v1/threads/{id}/runs` asks right after.
    /// Sent again with its `clientKey`, a message that was given a run is not given another.
    #[serde(default)]
    pub run_agent: Option<String>,
}

/// What `POST /v1/threads/{id}/attachments?name=` answers: a file that is in no message yet. The
/// body is the file's bytes, at most 25 MiB, and its `Content-Type` the type it is said to have.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AttachmentView {
    /// Its id, to give to the message.
    pub id: String,
    /// The name it was given.
    pub name: String,
    /// Its media type.
    pub mime: String,
    /// How many bytes it has.
    #[ts(type = "number")]
    pub size: u64,
    /// What the gateway found it to be: `image`, `text` or `other`.
    pub kind: String,
}

/// What `POST /v1/threads/{id}/messages` answers: the message, and the run that answers it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PostedMessage {
    /// The message.
    #[serde(flatten)]
    pub message: MessageView,
    /// The run `runAgent` asked for, or the one that was already at work in the thread. Null when
    /// none was asked for, or when it could not be started: the message is there either way, and
    /// `POST /v1/threads/{id}/runs` says why.
    pub run: Option<RunView>,
}

/// `PATCH /v1/threads/{id}/messages/{messageId}`: a message the owner wrote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct EditMessageRequest {
    /// The new content: text parts.
    pub parts: Vec<MessagePartView>,
}

/// `PUT /v1/threads/{id}/agents/{agent_id}/machine`: where the agent works in this conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SetThreadMachineRequest {
    /// `gateway`, or the id of a connected machine of the workspace.
    pub machine: String,
}
