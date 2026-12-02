//! Adding, reading and consuming an agent's events, and the events a message writes.

use crate::messages::{Author, Message};
use crate::threads::ThreadId;
use crate::tokens::random_id;
use crate::{AgentId, Database, StoreError, TenantCtx};
use jian_core::MessagePart;
use serde_json::json;
use sqlx::AssertSqlSafe;

use super::{
    AgentEvent, EVENT_COLUMNS, EventRow, MAX_EVENT_PAYLOAD_BYTES, MAX_KIND_BYTES, MESSAGE_EVENT,
    MESSAGE_EXCERPT_CHARS, NewEvent, Target, WAKE_LATER_EVENT, plain_key,
};

impl Database {
    /// Writes an event into `agent`'s box. `None` when the key had been used and nothing was
    /// written. Refuses an unknown or archived agent, a bad kind, a payload that is not an
    /// object or is over [`MAX_EVENT_PAYLOAD_BYTES`], and a thread the agent is not in.
    pub async fn add_event(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        new: NewEvent,
    ) -> Result<Option<AgentEvent>, StoreError> {
        const ACTION: &str = "write an event";
        if new.kind.is_empty() || new.kind.len() > MAX_KIND_BYTES {
            return Err(StoreError::InvalidWorkspace(
                "an event kind is 1 to 64 bytes",
            ));
        }
        if !new.payload.is_object() {
            return Err(StoreError::InvalidWorkspace(
                "an event payload is a JSON object",
            ));
        }
        let payload = new.payload.to_string();
        if payload.len() > MAX_EVENT_PAYLOAD_BYTES {
            return Err(StoreError::InvalidWorkspace(
                "an event payload is at most 32 KiB",
            ));
        }
        let key = plain_key(new.key.as_ref())?;
        let mut tx = self.begin(ctx).await?;
        let known: Option<i32> =
            sqlx::query_scalar("SELECT 1 FROM agents WHERE id = $1 AND archived_at IS NULL")
                .bind(agent.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        if known.is_none() {
            return Err(StoreError::InvalidWorkspace("no such agent"));
        }
        if let Some(thread) = &new.thread {
            let inside: Option<i32> = sqlx::query_scalar(
                "SELECT 1 FROM thread_participants \
                 WHERE thread_id = $1 AND agent_id = $2 AND left_at IS NULL",
            )
            .bind(thread.as_str())
            .bind(agent.as_str())
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
            if inside.is_none() {
                return Err(StoreError::InvalidWorkspace(
                    "the agent is not in that thread",
                ));
            }
        }
        let row: Option<EventRow> = sqlx::query_as(AssertSqlSafe(format!(
            "INSERT INTO agent_inbox (id, agent_id, kind, payload, thread_id, available_ms, dedupe_key) \
             VALUES ($1, $2, $3, $4::text::jsonb, $5, $6, $7) \
             ON CONFLICT (agent_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING \
             RETURNING {EVENT_COLUMNS}"
        )))
        .bind(random_id("inb_")?)
        .bind(agent.as_str())
        .bind(&new.kind)
        .bind(payload)
        .bind(new.thread.as_ref().map(ThreadId::as_str))
        .bind(new.available_ms)
        .bind(key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        row.map(AgentEvent::try_from).transpose()
    }

    /// The events of `agent` a wake would take at `now_ms`: not consumed and available by then,
    /// oldest first, at most `limit`.
    pub async fn pending_events(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        now_ms: i64,
        limit: u32,
    ) -> Result<Vec<AgentEvent>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<EventRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {EVENT_COLUMNS} FROM agent_inbox \
             WHERE agent_id = $1 AND consumed_at IS NULL AND kind <> 'schedule' AND available_ms <= $2 \
             ORDER BY seq LIMIT $3"
        )))
        .bind(agent.as_str())
        .bind(now_ms)
        .bind(i64::from(limit))
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read an agent's events"))?;
        rows.into_iter().map(AgentEvent::try_from).collect()
    }

    /// Marks events of `agent` consumed. Only the ones still waiting count; returns how many.
    pub async fn consume_events(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        ids: &[String],
    ) -> Result<u64, StoreError> {
        const ACTION: &str = "consume events";
        let mut tx = self.begin(ctx).await?;
        let done = sqlx::query(
            "UPDATE agent_inbox SET consumed_at = now() \
             WHERE agent_id = $1 AND id = ANY($2) AND consumed_at IS NULL",
        )
        .bind(agent.as_str())
        .bind(ids)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(done)
    }

    /// The agents with an event that has waited `settle_ms` since it counted, each with the
    /// `seq` of its oldest such event. This is the debounce: a burst keeps the oldest event
    /// young for `settle_ms` and then all of it is one wake.
    pub async fn agents_to_wake(
        &self,
        ctx: &TenantCtx,
        now_ms: i64,
        settle_ms: i64,
    ) -> Result<Vec<(AgentId, i64)>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<(String, i64)> = sqlx::query_as(
            "SELECT i.agent_id, min(i.seq) FROM agent_inbox i \
             JOIN agents a ON a.id = i.agent_id \
             LEFT JOIN agent_config c ON c.agent_id = i.agent_id \
             WHERE i.consumed_at IS NULL AND i.kind <> 'schedule' AND a.archived_at IS NULL \
               AND COALESCE(c.proactivity, 'suggest') <> 'off' \
               AND i.available_ms + $2 <= $1 \
             GROUP BY i.agent_id ORDER BY min(i.seq)",
        )
        .bind(now_ms)
        .bind(settle_ms)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("find the agents to wake"))?;
        Ok(rows
            .into_iter()
            .map(|(agent, seq)| (AgentId::new(agent), seq))
            .collect())
    }

    /// What a wake needs to know of `thread` for `agent`: whether the agent is in it and whether
    /// it already has a run there that has not ended.
    pub async fn wake_target(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
    ) -> Result<Target, StoreError> {
        const ACTION: &str = "look at a thread for a wake";
        let mut tx = self.begin(ctx).await?;
        let inside: Option<i32> = sqlx::query_scalar(
            "SELECT 1 FROM thread_participants \
             WHERE thread_id = $1 AND agent_id = $2 AND left_at IS NULL",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if inside.is_none() {
            return Ok(Target::NotInThread);
        }
        let busy: Option<i32> = sqlx::query_scalar(
            "SELECT 1 FROM runs WHERE thread_id = $1 AND agent_id = $2 \
             AND state IN ('queued', 'running', 'waiting')",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        Ok(if busy.is_some() {
            Target::Busy
        } else {
            Target::Free
        })
    }

    /// How many `wake_later` events of `agent` are waiting.
    pub async fn pending_later(&self, ctx: &TenantCtx, agent: &AgentId) -> Result<i64, StoreError> {
        let mut tx = self.begin(ctx).await?;
        sqlx::query_scalar(
            "SELECT count(*) FROM agent_inbox \
             WHERE agent_id = $1 AND kind = $2 AND consumed_at IS NULL",
        )
        .bind(agent.as_str())
        .bind(WAKE_LATER_EVENT)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query("count the wakes an agent asked for"))
    }
}
/// Writes, in the transaction that wrote `message`, an event for each agent of its group thread
/// that the message does not cite. A message cites an agent when its text has `@` and the
/// agent's name (any case), or when it answers a message the agent wrote: those are for the
/// caller to start a run on, so they are no event. Direct and channel threads, system messages
/// and an agent's own messages make none.
pub(crate) async fn record_message_events(
    tx: &mut sqlx::PgConnection,
    message: &Message,
    agents: &[AgentId],
) -> Result<(), StoreError> {
    const ACTION: &str = "write the events of a message";
    if matches!(message.author, Author::System) || agents.is_empty() {
        return Ok(());
    }
    let kind: Option<String> = sqlx::query_scalar("SELECT kind FROM threads WHERE id = $1")
        .bind(message.thread.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
    if kind.as_deref() != Some("group") {
        return Ok(());
    }
    let text: String = message
        .parts
        .iter()
        .filter_map(|part| match part {
            MessagePart::Text(text) => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    let lowered = text.to_lowercase();
    let replied_to: Option<String> = match &message.reply_to {
        Some(reply) => sqlx::query_scalar("SELECT author_agent FROM messages WHERE id = $1")
            .bind(reply.as_str())
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?
            .flatten(),
        None => None,
    };
    let (author_kind, author_id) = match &message.author {
        Author::Owner => ("member", None),
        Author::Agent(id) => ("agent", Some(id.to_string())),
        Author::External { id, .. } => ("external", Some(id.clone())),
        Author::System => ("system", None),
    };
    let excerpt: String = text.chars().take(MESSAGE_EXCERPT_CHARS).collect();
    let payload = json!({
        "messageId": message.id.as_str(),
        "seq": message.seq,
        "author": { "kind": author_kind, "id": author_id },
        "text": excerpt,
    });
    for agent in agents {
        if matches!(&message.author, Author::Agent(own) if own == agent) {
            continue;
        }
        let name: Option<String> =
            sqlx::query_scalar("SELECT name FROM agents WHERE id = $1 AND archived_at IS NULL")
                .bind(agent.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        let Some(name) = name else { continue };
        let cited = replied_to.as_deref() == Some(agent.as_str())
            || lowered.contains(&format!("@{}", name.to_lowercase()));
        if cited {
            continue;
        }
        sqlx::query(
            "INSERT INTO agent_inbox (id, agent_id, kind, payload, thread_id, available_ms, dedupe_key) \
             VALUES ($1, $2, $3, $4::text::jsonb, $5, \
                     (extract(epoch FROM clock_timestamp()) * 1000)::bigint, $6) \
             ON CONFLICT (agent_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING",
        )
        .bind(random_id("inb_")?)
        .bind(agent.as_str())
        .bind(MESSAGE_EVENT)
        .bind(payload.to_string())
        .bind(message.thread.as_str())
        .bind(format!("msg:{}", message.id))
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
    }
    Ok(())
}
