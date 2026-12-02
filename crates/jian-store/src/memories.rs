//! What an agent remembers: notes under a key, permanent or flash, with where they were learned.
//!
//! A memory belongs to the AGENT, not to a person. These calls take an [`AgentId`] and trust the
//! caller to have checked [`Database::agent`] first (the routes do, and answer 404 for an agent
//! the home does not have); the runtime, which acts as the agent, calls them directly.
//!
//! # Time
//!
//! Every call that depends on the clock takes `now_ms` (Unix milliseconds) instead of reading it,
//! so a flash memory's expiry is tested by moving a number. A flash memory is `1..=24` hours long
//! and is invisible to every read once `now_ms` reaches its `expires_at`; [`purge_memories`]
//! deletes the rows later, which changes nothing a reader sees.
//!
//! [`purge_memories`]: Database::purge_memories
//!
//! # Versions
//!
//! Each write bumps `version`. A caller that read version `n` writes with `expected_version =
//! Some(n)` and gets [`StoreError::VersionConflict`] if somebody wrote in between;
//! `Some(0)` means "create, and fail if it exists"; `None` writes whatever is there. A permanent
//! memory never turns flash (its expiry is kept null whatever the write asks); a flash one
//! written without `flash_hours` becomes permanent.
//!
//! # Origin and recall
//!
//! Each memory remembers the thread it was learned in, that thread's kind and who was in it
//! (a snapshot: people come and go). A write that names no thread corrects the text: what was
//! learned in a private chat stays of that chat, whoever puts it right. The store does not judge what is safe to say; it exposes the
//! origin and, through [`RecallScope`], withholds what was learned in a conversation from others
//! where somebody who was not in it is present.

pub(crate) mod links;
pub(crate) mod recall;

mod listing;
mod writing;

use crate::StoreError;
use crate::machines::iso;
use crate::threads::ThreadId;

/// The longest memory text, in characters.
pub const MAX_MEMORY_CHARS: usize = 20_000;
/// The longest key, in characters.
pub const MAX_MEMORY_KEY: usize = 100;
/// How many other memories one memory may be linked to.
pub const MAX_MEMORY_LINKS: usize = 12;
/// The longest a flash memory lasts, in hours.
pub const MAX_FLASH_HOURS: u32 = 24;
/// The most memories one read returns.
pub const MAX_MEMORY_PAGE: u32 = 100;
/// The longest search text used, in characters.
const MAX_QUERY_CHARS: usize = 200;

/// Where a memory was learned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OriginKind {
    /// A direct chat.
    Dm,
    /// A group.
    Group,
    /// A conversation of an agent's channel (a chat of an outside app).
    Channel,
    /// Written outside any thread, by a person or by the agent on its own.
    Manual,
    /// From the old Jian, whose conversation is unknown.
    Imported,
}

impl OriginKind {
    /// The stored word.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dm => "dm",
            Self::Group => "group",
            Self::Channel => "channel",
            Self::Manual => "manual",
            Self::Imported => "imported",
        }
    }

    fn parse(text: &str) -> Result<Self, StoreError> {
        Ok(match text {
            "dm" => Self::Dm,
            "group" => Self::Group,
            "channel" => Self::Channel,
            "manual" => Self::Manual,
            "imported" => Self::Imported,
            _ => {
                return Err(StoreError::InvalidWorkspace(
                    "a stored memory has an unknown origin",
                ));
            }
        })
    }
}

/// Where a memory came from, as the store saw it when the memory was written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MemoryOrigin {
    /// The thread, when it still exists.
    pub thread: Option<ThreadId>,
    /// What kind of place it was.
    pub kind: OriginKind,
    /// Who was there besides the owner: `agent:<id>` or `external:<id>`. One stored before a home
    /// had one person may also name a `member:<id>`.
    pub participants: Vec<String>,
}

/// One memory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Memory {
    /// The key, `[a-z0-9_-]{1,100}`, unique per agent.
    pub key: String,
    /// The text.
    pub content: String,
    /// Starts at 1 and grows with each write.
    pub version: i64,
    /// When a flash memory ends, as ISO 8601; `None` for a permanent one.
    pub expires_at: Option<String>,
    /// Where it was learned.
    pub origin: MemoryOrigin,
    /// When it was first written.
    pub created_at: String,
    /// When it was last written.
    pub updated_at: String,
}

/// What a write says.
#[derive(Clone, Debug, Default)]
pub struct MemoryWrite {
    /// The text.
    pub content: String,
    /// The version the caller read (see the module's note).
    pub expected_version: Option<i64>,
    /// Makes it a flash memory of this many hours (`1..=24`); `None` is permanent.
    pub flash_hours: Option<u32>,
    /// The thread the agent is in while it learns this; `None` for a write outside any.
    pub origin: Option<ThreadId>,
}

/// Which memories an agent may bring into a conversation.
///
/// What was learned in a conversation was told to the people in it: [`RecallScope::Thread`] keeps
/// to the rule of [`recallable_memory`](crate::Database::recallable_memory), the one an agent is held to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RecallScope {
    /// Every memory, with its origin: for the agent's own owners and for management screens.
    Everything,
    /// What may be brought into this thread.
    Thread(ThreadId),
}

/// What to read from an agent's memories.
#[derive(Clone, Debug)]
pub struct MemoryQuery {
    /// Which memories may be brought (see [`RecallScope`]).
    pub scope: RecallScope,
    /// Words to match (Postgres full-text, `simple` configuration), best match first, in one
    /// page without a cursor. Without it, by key.
    pub search: Option<String>,
    /// The last key of the previous page.
    pub after: Option<String>,
    /// At most this many (never above [`MAX_MEMORY_PAGE`]).
    pub limit: u32,
}

/// A page of memories, by key. `next` is the last key returned when there may be more.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MemoryPage {
    /// The memories.
    pub items: Vec<Memory>,
    /// Pass it as `after` for the next page.
    pub next: Option<String>,
}

#[derive(sqlx::FromRow)]
pub(crate) struct Row {
    pub(crate) key: String,
    content: String,
    version: i64,
    expires_at: Option<String>,
    origin_thread_id: Option<String>,
    origin_kind: String,
    origin_participants: Vec<String>,
    created_at: String,
    updated_at: String,
}

impl TryFrom<Row> for Memory {
    type Error = StoreError;

    fn try_from(row: Row) -> Result<Self, StoreError> {
        Ok(Self {
            key: row.key,
            content: row.content,
            version: row.version,
            expires_at: row.expires_at,
            origin: MemoryOrigin {
                thread: row.origin_thread_id.map(ThreadId::new),
                kind: OriginKind::parse(&row.origin_kind)?,
                participants: row.origin_participants,
            },
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
    }
}

pub(crate) const COLUMNS: &str = concat!(
    "m.key, m.content, m.version, ",
    iso!("m.expires_at"),
    " AS expires_at, m.origin_thread_id, m.origin_kind, m.origin_participants, ",
    iso!("m.created_at"),
    " AS created_at, ",
    iso!("m.updated_at"),
    " AS updated_at"
);

/// `now` as the SQL expression of a bound Unix-millisecond number.
pub(crate) fn at(placeholder: &str) -> String {
    format!("to_timestamp({placeholder}::double precision / 1000.0)")
}

/// A key as the old Jian wrote it: lowercase letters, digits, `_` and `-`.
pub(crate) fn valid_key(key: &str) -> bool {
    (1..=MAX_MEMORY_KEY).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn check_key(key: &str) -> Result<(), StoreError> {
    if valid_key(key) {
        Ok(())
    } else {
        Err(StoreError::InvalidWorkspace(
            "a memory key is 1 to 100 of a-z, 0-9, _ and -",
        ))
    }
}

/// The SQL condition that keeps the memories `scope` allows; `$k` is the placeholder that holds
/// the thread's id. Constants only.
fn recall_sql(scope: &RecallScope, thread: &str) -> String {
    match scope {
        RecallScope::Everything => format!("({thread}::text IS NOT NULL)"),
        RecallScope::Thread(_) => crate::memories::recall::recallable(thread),
    }
}
