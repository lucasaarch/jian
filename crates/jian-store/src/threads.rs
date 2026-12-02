//! Threads: the direct chats, groups and channel conversations the home's owner and its agents
//! talk in, and which agents are in them.
//!
//! Whoever is signed in to the home sees and writes in every thread of it. The person is not a
//! participant: a direct chat is the owner and one agent, a group the owner and its agents. A
//! `channel` thread also has the people outside the home that the channel carries.

use jian_core::ThreadKind;
use sqlx::AssertSqlSafe;

use crate::machines::{MAX_PAGE, Page, iso};
use crate::tokens::{AccountId, random_id, subject_id};
use crate::{AgentId, Database, StoreError, TenantCtx};

subject_id! {
    /// A thread of a tenant.
    ThreadId,
}

/// The most characters of a thread's title.
pub const MAX_THREAD_TITLE_CHARS: usize = 120;
/// The most agents in one thread.
pub const MAX_PARTICIPANTS: usize = 100;

/// Who takes part in a thread besides the owner.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Who {
    /// An agent.
    Agent(AgentId),
    /// Someone outside the home that a channel carries: an id the channel gave them, and the
    /// name it showed.
    External {
        /// The channel's id for the person.
        id: String,
        /// The name the channel showed.
        label: String,
    },
}

/// Where a channel thread comes from: the agent's channel and the chat's id there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChannelOrigin {
    /// The agent the channel belongs to.
    pub agent: AgentId,
    /// The channel (`whatsapp`, `telegram`, `email`).
    pub channel: String,
    /// The id the channel gives the chat.
    pub external_id: String,
}

/// One thread as stored.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Thread {
    /// The thread's id.
    pub id: ThreadId,
    /// Where it sits in the tenant's threads: a number that only grows, the page cursor.
    pub seq: i64,
    /// Direct chat, group or channel conversation.
    pub kind: ThreadKind,
    /// A title, when it has one.
    pub title: Option<String>,
    /// The account that started it; `None` for a channel conversation.
    pub created_by: Option<AccountId>,
    /// Where a channel thread comes from; `None` for the other kinds.
    pub origin: Option<ChannelOrigin>,
    /// When it was made, UTC ISO 8601.
    pub created_at: String,
    /// When its last message was written.
    pub last_message_at: Option<String>,
    /// It was put away.
    pub archived: bool,
    /// The thread that asked for it, when it is a subagent's.
    pub parent: Option<ThreadId>,
    /// The agents in it now, in the order they joined.
    pub agents: Vec<AgentId>,
}

/// A thread to start.
#[derive(Clone, Debug)]
pub struct NewThread {
    /// [`ThreadKind::Dm`] or [`ThreadKind::Group`]; a channel thread is opened by the channel.
    pub kind: ThreadKind,
    /// A title.
    pub title: Option<String>,
    /// The agents.
    pub agents: Vec<AgentId>,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    seq: i64,
    kind: String,
    title: Option<String>,
    created_by: Option<String>,
    origin_agent_id: Option<String>,
    origin_channel: Option<String>,
    origin_external_id: Option<String>,
    created_at: String,
    last_message_at: Option<String>,
    archived: bool,
    parent_thread: Option<String>,
}

#[derive(sqlx::FromRow)]
struct AgentRow {
    thread_id: String,
    agent_id: String,
}

pub(crate) const THREAD_COLUMNS: &str = concat!(
    "t.id, t.seq, t.kind, t.title, t.created_by, t.origin_agent_id, t.origin_channel, \
     t.origin_external_id, ",
    iso!("t.created_at"),
    " AS created_at, ",
    iso!("t.last_message_at"),
    " AS last_message_at, t.archived_at IS NOT NULL AS archived, \
     (SELECT sa.parent_thread FROM subagents sa WHERE sa.child_thread = t.id) AS parent_thread"
);

async fn assemble(tx: &mut sqlx::PgConnection, rows: Vec<Row>) -> Result<Vec<Thread>, StoreError> {
    let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
    let parts: Vec<AgentRow> = sqlx::query_as(
        "SELECT thread_id, agent_id FROM thread_participants \
         WHERE thread_id = ANY($1) AND agent_id IS NOT NULL AND left_at IS NULL ORDER BY id",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(StoreError::query("read the agents of threads"))?;
    rows.into_iter()
        .map(|row| {
            let kind = ThreadKind::parse(&row.kind).ok_or(StoreError::InvalidWorkspace(
                "a stored thread has an unknown kind",
            ))?;
            let origin = match (
                row.origin_agent_id,
                row.origin_channel,
                row.origin_external_id,
            ) {
                (Some(agent), Some(channel), Some(external_id)) => Some(ChannelOrigin {
                    agent: AgentId::new(agent),
                    channel,
                    external_id,
                }),
                _ => None,
            };
            let agents = parts
                .iter()
                .filter(|p| p.thread_id == row.id)
                .map(|p| AgentId::new(&p.agent_id))
                .collect();
            Ok(Thread {
                id: ThreadId::new(row.id),
                seq: row.seq,
                kind,
                title: row.title,
                created_by: row.created_by.map(AccountId::new),
                origin,
                created_at: row.created_at,
                last_message_at: row.last_message_at,
                archived: row.archived,
                parent: row.parent_thread.map(ThreadId::new),
                agents,
            })
        })
        .collect()
}

fn clean_title(title: Option<&str>) -> Result<Option<String>, StoreError> {
    let Some(title) = title.map(str::trim).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    if title.chars().count() > MAX_THREAD_TITLE_CHARS || title.chars().any(char::is_control) {
        return Err(StoreError::InvalidWorkspace(
            "a title has at most 120 characters and no control characters",
        ));
    }
    Ok(Some(title.to_owned()))
}

impl Database {
    /// Starts a direct chat or a group of `creator`'s. The agents must exist and not be archived,
    /// else `None`. A direct chat has exactly one agent; a group at least one.
    pub async fn create_thread(
        &self,
        ctx: &TenantCtx,
        creator: &AccountId,
        new: &NewThread,
    ) -> Result<Option<Thread>, StoreError> {
        const ACTION: &str = "start a thread";
        let title = clean_title(new.title.as_deref())?;
        let mut agents: Vec<&AgentId> = Vec::new();
        for agent in &new.agents {
            if !agents.contains(&agent) {
                agents.push(agent);
            }
        }
        match new.kind {
            ThreadKind::Dm if agents.len() == 1 => {}
            ThreadKind::Dm => {
                return Err(StoreError::InvalidWorkspace(
                    "a direct chat is you and exactly one agent",
                ));
            }
            ThreadKind::Group if !agents.is_empty() => {}
            ThreadKind::Group => {
                return Err(StoreError::InvalidWorkspace(
                    "a group needs an agent besides you",
                ));
            }
            ThreadKind::Channel => {
                return Err(StoreError::InvalidWorkspace(
                    "channel threads are opened by their channel",
                ));
            }
        }
        if agents.len() > MAX_PARTICIPANTS {
            return Err(StoreError::InvalidWorkspace("too many participants"));
        }
        for agent in &agents {
            if !self.live_agent(ctx, agent).await? {
                return Ok(None);
            }
        }
        let id = random_id("thr_")?;
        let mut tx = self.begin(ctx).await?;
        sqlx::query("INSERT INTO threads (id, kind, title, created_by) VALUES ($1, $2, $3, $4)")
            .bind(&id)
            .bind(new.kind.as_str())
            .bind(&title)
            .bind(creator.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        for agent in agents {
            insert_participant(&mut tx, &id, &Who::Agent(agent.clone())).await?;
        }
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.thread(ctx, &ThreadId::new(id)).await
    }

    /// One thread of the tenant.
    pub async fn thread(
        &self,
        ctx: &TenantCtx,
        id: &ThreadId,
    ) -> Result<Option<Thread>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {THREAD_COLUMNS} FROM threads t WHERE t.id = $1"
        )))
        .bind(id.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read a thread"))?;
        Ok(assemble(&mut tx, rows).await?.pop())
    }

    /// What kind of thread it is; `None` when there is no such thread.
    pub async fn thread_kind(
        &self,
        ctx: &TenantCtx,
        id: &ThreadId,
    ) -> Result<Option<ThreadKind>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let kind: Option<String> = sqlx::query_scalar("SELECT kind FROM threads WHERE id = $1")
            .bind(id.as_str())
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query("read a thread's kind"))?;
        Ok(kind.as_deref().and_then(ThreadKind::parse))
    }

    /// What the owner may do in a thread: `None` when there is no such thread, else its kind and
    /// whether they write in it. A channel's conversation is between its agent and people outside
    /// the home: the owner reads it and does not write.
    pub(crate) async fn thread_access(
        &self,
        ctx: &TenantCtx,
        id: &ThreadId,
    ) -> Result<Option<(ThreadKind, bool)>, StoreError> {
        Ok(self
            .thread_kind(ctx, id)
            .await?
            .map(|kind| (kind, kind != ThreadKind::Channel)))
    }

    /// The tenant's threads, newest first, those with a smaller [`Thread::seq`] than `before`
    /// when given, at most `limit` (never above [`MAX_PAGE`]). `Page::next` is the last `seq`
    /// returned: pass it as `before` for the older ones. With `agent`, only the threads that
    /// agent is in.
    pub async fn list_threads(
        &self,
        ctx: &TenantCtx,
        agent: Option<&AgentId>,
        before: Option<i64>,
        limit: u32,
    ) -> Result<Page<Thread>, StoreError> {
        let limit = limit.clamp(1, MAX_PAGE);
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {THREAD_COLUMNS} FROM threads t \
             WHERE t.seq < $1 AND t.archived_at IS NULL \
             AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM thread_participants ap \
                  WHERE ap.thread_id = t.id AND ap.agent_id = $2 AND ap.left_at IS NULL)) \
             ORDER BY t.seq DESC LIMIT $3"
        )))
        .bind(before.unwrap_or(i64::MAX))
        .bind(agent.map(AgentId::as_str))
        .bind(i64::from(limit) + 1)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list threads"))?;
        let mut items = assemble(&mut tx, rows).await?;
        let more = items.len() > limit as usize;
        items.truncate(limit as usize);
        let next = if more {
            items.last().map(|t| t.seq)
        } else {
            None
        };
        Ok(Page { items, next })
    }

    /// "Entering an agent": the threads of one agent. `None` when there is no such agent.
    pub async fn list_agent_threads(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        before: Option<i64>,
        limit: u32,
    ) -> Result<Option<Page<Thread>>, StoreError> {
        if self.agent(ctx, agent).await?.is_none() {
            return Ok(None);
        }
        self.list_threads(ctx, Some(agent), before, limit)
            .await
            .map(Some)
    }
}

/// Writes one participation in the caller's transaction. Already in: nothing changes.
pub(crate) async fn insert_participant(
    tx: &mut sqlx::PgConnection,
    thread: &str,
    who: &Who,
) -> Result<(), StoreError> {
    let (agent, external, label) = match who {
        Who::Agent(a) => (Some(a.as_str()), None, None),
        Who::External { id, label } => (None, Some(id.as_str()), Some(label.as_str())),
    };
    sqlx::query(
        "INSERT INTO thread_participants (thread_id, agent_id, external_id, external_label) \
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
    )
    .bind(thread)
    .bind(agent)
    .bind(external)
    .bind(label)
    .execute(&mut *tx)
    .await
    .map_err(StoreError::query("add a participant"))?;
    Ok(())
}
