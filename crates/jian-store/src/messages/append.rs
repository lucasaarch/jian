//! Appending a message under the thread's row lock, and the agents in a thread.

use crate::threads::ThreadId;
use crate::tokens::random_id;
use crate::{AgentId, StoreError};
use jian_core::MessagePart;
use sqlx::AssertSqlSafe;

use super::MessageId;
use super::parts::encode_parts;
use super::{Author, MESSAGE_COLUMNS, Posted, Row};

/// What [`append`] writes. `created_at` and `legacy_id` are for the import of the old Jian.
pub(crate) struct Append<'a> {
    pub thread: &'a ThreadId,
    pub author: &'a Author,
    pub parts: &'a [MessagePart],
    pub reply_to: Option<&'a MessageId>,
    pub client_key: Option<&'a str>,
    pub created_at: Option<&'a str>,
    pub legacy_id: Option<&'a str>,
}

/// Writes one message in the caller's transaction, under the thread's row lock. `None` when the
/// thread does not exist.
pub(crate) async fn append(
    tx: &mut sqlx::PgConnection,
    new: &Append<'_>,
) -> Result<Option<Posted>, StoreError> {
    const ACTION: &str = "write a message";
    let locked: Option<i64> =
        sqlx::query_scalar("SELECT next_seq FROM threads WHERE id = $1 FOR UPDATE")
            .bind(new.thread.as_str())
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
    let Some(seq) = locked else {
        return Ok(None);
    };
    if let Some(key) = new.client_key {
        let known: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m \
             WHERE m.thread_id = $1 AND m.author_key = $2 AND m.client_key = $3"
        )))
        .bind(new.thread.as_str())
        .bind(new.author.key())
        .bind(key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if let Some(row) = known {
            return Ok(Some(Posted {
                message: row.try_into()?,
                created: false,
            }));
        }
    }
    if let Some(reply) = new.reply_to {
        let same: Option<i32> =
            sqlx::query_scalar("SELECT 1 FROM messages WHERE id = $1 AND thread_id = $2")
                .bind(reply.as_str())
                .bind(new.thread.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        if same.is_none() {
            return Err(StoreError::InvalidWorkspace(
                "a reply answers a message of the same thread",
            ));
        }
    }
    let (agent, external, label) = match new.author {
        Author::Owner | Author::System => (None, None, None),
        Author::Agent(a) => (Some(a.as_str()), None, None),
        Author::External { id, label } => (None, Some(id.as_str()), Some(label.as_str())),
    };
    let id = random_id("msg_")?;
    let row: Row = sqlx::query_as(AssertSqlSafe(format!(
        "WITH m AS (INSERT INTO messages (id, thread_id, seq, author_kind, \
            author_agent, author_external_id, author_external_label, parts, reply_to, client_key, \
            created_at, legacy_id) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, \
            COALESCE($11::timestamptz, now()), $12) RETURNING *) \
         SELECT {MESSAGE_COLUMNS} FROM m"
    )))
    .bind(&id)
    .bind(new.thread.as_str())
    .bind(seq)
    .bind(new.author.kind())
    .bind(agent)
    .bind(external)
    .bind(label)
    .bind(encode_parts(new.parts))
    .bind(new.reply_to.map(MessageId::as_str))
    .bind(new.client_key)
    .bind(new.created_at)
    .bind(new.legacy_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(StoreError::query(ACTION))?;
    sqlx::query(
        "UPDATE threads SET next_seq = next_seq + 1, \
         last_message_at = GREATEST(COALESCE(last_message_at, '-infinity'), \
            COALESCE($2::timestamptz, now())) WHERE id = $1",
    )
    .bind(new.thread.as_str())
    .bind(new.created_at)
    .execute(&mut *tx)
    .await
    .map_err(StoreError::query(ACTION))?;
    Ok(Some(Posted {
        message: row.try_into()?,
        created: true,
    }))
}
/// The agents in a thread now.
pub(crate) async fn agents_in(
    tx: &mut sqlx::PgConnection,
    thread: &ThreadId,
) -> Result<Vec<AgentId>, StoreError> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT agent_id FROM thread_participants \
         WHERE thread_id = $1 AND agent_id IS NOT NULL AND left_at IS NULL ORDER BY id",
    )
    .bind(thread.as_str())
    .fetch_all(&mut *tx)
    .await
    .map_err(StoreError::query("read the agents of a thread"))?;
    Ok(ids.into_iter().map(AgentId::new).collect())
}
