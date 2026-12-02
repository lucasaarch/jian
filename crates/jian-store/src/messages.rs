//! Messages: what is written in a thread, in order, by whom.
//!
//! Every message has a `seq` that counts from 1 within its thread, with no hole and no repeat:
//! whoever appends first locks the thread's row (`FOR UPDATE`), reads `next_seq`, writes the
//! message and moves `next_seq`, all in one transaction, so two writers take turns. A message's
//! author is kept as one of four kinds: the owner, an agent, someone outside, or the system.
//!
//! Sending the same `client_key` twice as the same author in a thread is one message: the
//! second call returns the first with `created: false`. Deleting keeps the row and its `seq` and
//! empties its parts, so a reader's cursor never skips.
//!
//! # The hook for the agent loop
//!
//! After a message is written to a thread that has an agent in it, the database calls its
//! [`ThreadObserver`] ([`Database::with_thread_observer`]). Today that is a no-op that only logs.
//! The agent event box does not hang on it: a group message writes its events itself, in its own
//! transaction (see `agent_events`). The observer runs after the commit, must not block, and its
//! failure never undoes a message.

mod append;
mod parts;
mod post;
mod read_edit;

use std::sync::Arc;

use jian_core::{MessagePart, MessageParts};

use crate::machines::iso;
use crate::threads::ThreadId;
use crate::tokens::subject_id;
use crate::{AgentId, Database, StoreError, TenantId};
pub(crate) use append::{Append, append};
pub(crate) use parts::decode_parts;

subject_id! {
    /// A message of a tenant.
    MessageId,
}

/// The longest client key, in bytes.
pub const MAX_CLIENT_KEY: usize = 200;

/// Who wrote a message.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Author {
    /// The home's owner, whichever token they used. Stored as `member`.
    Owner,
    /// An agent.
    Agent(AgentId),
    /// Someone outside the home, through a channel.
    External {
        /// The channel's id for the person.
        id: String,
        /// The name the channel showed.
        label: String,
    },
    /// Jian itself.
    System,
}

impl Author {
    /// `member`, `agent`, `external` or `system`.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Owner => "member",
            Self::Agent(_) => "agent",
            Self::External { .. } => "external",
            Self::System => "system",
        }
    }

    fn key(&self) -> String {
        match self {
            Self::Owner => "member:".to_owned(),
            Self::Agent(a) => format!("agent:{a}"),
            Self::External { id, .. } => format!("external:{id}"),
            Self::System => "system:".to_owned(),
        }
    }
}

/// One message as stored.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Message {
    /// The message's id.
    pub id: MessageId,
    /// Its thread.
    pub thread: ThreadId,
    /// Its place in the thread, from 1.
    pub seq: i64,
    /// Who wrote it.
    pub author: Author,
    /// What it says. Empty for a deleted message.
    pub parts: Vec<MessagePart>,
    /// The message it answers, in the same thread.
    pub reply_to: Option<MessageId>,
    /// The key the writer gave it, so a retry is not a second message.
    pub client_key: Option<String>,
    /// When it was written, UTC ISO 8601.
    pub created_at: String,
    /// When it was last edited.
    pub edited_at: Option<String>,
    /// It was deleted: its parts are gone, its place is not.
    pub deleted: bool,
}

/// A message to write.
#[derive(Clone, Debug)]
pub struct NewMessage {
    /// What it says.
    pub parts: MessageParts,
    /// The message it answers.
    pub reply_to: Option<MessageId>,
    /// A key that makes sending it twice one message.
    pub client_key: Option<String>,
}

/// What writing a message did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Posted {
    /// The message, new or the one written earlier under the same key.
    pub message: Message,
    /// `false` when the key had been used and nothing was written.
    pub created: bool,
}

/// Which messages to read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Window {
    /// The newest ones.
    Latest,
    /// The ones before this `seq`, newest of them last.
    Before(i64),
    /// The ones after this `seq`.
    After(i64),
}

/// A page of messages, oldest first.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MessagePage {
    /// The messages, in `seq` order.
    pub items: Vec<Message>,
    /// For [`Window::Latest`] and [`Window::Before`]: the `seq` to pass as `Before` for older
    /// ones. For [`Window::After`]: the one to pass as `After` for newer ones. `None` when there
    /// are no more in that direction.
    pub next: Option<i64>,
}

/// What the database tells its [`ThreadObserver`].
#[derive(Clone, Debug)]
pub struct MessageAppended {
    /// The tenant.
    pub tenant: TenantId,
    /// The thread.
    pub thread: ThreadId,
    /// The message.
    pub message: MessageId,
    /// Its place in the thread.
    pub seq: i64,
    /// Who wrote it: [`Author::kind`].
    pub author: &'static str,
    /// The agents in the thread when it was written.
    pub agents: Vec<AgentId>,
}

/// Called when a message is written to a thread with an agent in it. See the module's notes.
pub trait ThreadObserver: Send + Sync {
    /// A message was written and committed.
    fn message_appended(&self, event: &MessageAppended);
}

/// The observer a database starts with: it records that a message came and does nothing else.
#[derive(Debug)]
pub struct NoObserver;

impl ThreadObserver for NoObserver {
    fn message_appended(&self, event: &MessageAppended) {
        tracing::debug!(
            tenant = %event.tenant,
            thread = %event.thread,
            seq = event.seq,
            agents = event.agents.len(),
            "a message reached a thread with agents"
        );
    }
}

impl Database {
    /// Uses this observer instead of [`NoObserver`].
    #[must_use]
    pub fn with_thread_observer(mut self, observer: Arc<dyn ThreadObserver>) -> Self {
        self.observer = observer;
        self
    }
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    thread_id: String,
    seq: i64,
    author_kind: String,
    author_agent: Option<String>,
    author_external_id: Option<String>,
    author_external_label: Option<String>,
    parts: String,
    reply_to: Option<String>,
    client_key: Option<String>,
    created_at: String,
    edited_at: Option<String>,
    deleted: bool,
}

const MESSAGE_COLUMNS: &str = concat!(
    "m.id, m.thread_id, m.seq, m.author_kind, m.author_agent, \
     m.author_external_id, m.author_external_label, m.parts::text AS parts, m.reply_to, \
     m.client_key, ",
    iso!("m.created_at"),
    " AS created_at, ",
    iso!("m.edited_at"),
    " AS edited_at, m.deleted_at IS NOT NULL AS deleted"
);

impl TryFrom<Row> for Message {
    type Error = StoreError;

    fn try_from(row: Row) -> Result<Self, StoreError> {
        let author = match (row.author_kind.as_str(), row.author_agent) {
            ("member", _) => Author::Owner,
            ("agent", Some(agent)) => Author::Agent(AgentId::new(agent)),
            ("external", ..) => Author::External {
                id: row.author_external_id.unwrap_or_default(),
                label: row.author_external_label.unwrap_or_default(),
            },
            ("system", ..) => Author::System,
            _ => {
                return Err(StoreError::InvalidWorkspace(
                    "a stored message has no author",
                ));
            }
        };
        Ok(Self {
            parts: decode_parts(&row.parts)?,
            id: MessageId::new(row.id),
            thread: ThreadId::new(row.thread_id),
            seq: row.seq,
            author,
            reply_to: row.reply_to.map(MessageId::new),
            client_key: row.client_key,
            created_at: row.created_at,
            edited_at: row.edited_at,
            deleted: row.deleted,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_idempotency_key_tells_authors_apart() {
        let a = Author::Owner;
        let b = Author::Agent(AgentId::new("agt_1"));
        assert_ne!(a.key(), b.key());
    }
}
