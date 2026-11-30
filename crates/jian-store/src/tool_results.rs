//! What tools returned, whole, when it was too long for the model to be given all of it.
//!
//! A result belongs to the thread its run worked in: every call here takes that thread and finds
//! nothing of another's. Like the other calls of the agent's runtime, these take no viewer; the
//! runtime names its own run's thread, never one the model names.
//!
//! A result is kept for [`KEPT_DAYS`] days, and a thread keeps its newest [`KEPT_PER_THREAD`]. What
//! is past either goes when the next one is written.

use jian_core::MessagePart;

use crate::messages::decode_parts;
use crate::threads::ThreadId;
use crate::{Database, StoreError, TenantCtx};

/// The most of one result that is kept, in bytes.
pub const MAX_KEPT_RESULT_BYTES: usize = 1024 * 1024;
/// How many days a result is kept.
pub const KEPT_DAYS: i32 = 14;
/// How many results a thread keeps.
pub const KEPT_PER_THREAD: i64 = 50;

const CUT: &str = "\n[the rest was not kept]";

/// `text` as Postgres takes it, which has no NUL, and no longer than what is kept.
fn keepable(text: &str) -> String {
    let mut text = text.replace('\0', "\u{fffd}");
    if text.len() > MAX_KEPT_RESULT_BYTES {
        let mut end = MAX_KEPT_RESULT_BYTES - CUT.len();
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push_str(CUT);
    }
    text
}

impl Database {
    /// Keeps what `tool` returned in a run of `thread`, and gives the number it is read back by.
    pub async fn keep_result(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        tool: &str,
        text: &str,
    ) -> Result<i64, StoreError> {
        const ACTION: &str = "keep a tool's result";
        let mut tx = self.begin(ctx).await?;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO tool_results (thread_id, tool, content) VALUES ($1, $2, $3) RETURNING id",
        )
        .bind(thread.as_str())
        .bind(tool)
        .bind(keepable(text))
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        sqlx::query(
            "DELETE FROM tool_results WHERE created_at < now() - make_interval(days => $2) \
             OR (thread_id = $1 AND id <= (SELECT id FROM tool_results WHERE thread_id = $1 \
                                           ORDER BY id DESC OFFSET $3 LIMIT 1))",
        )
        .bind(thread.as_str())
        .bind(KEPT_DAYS)
        .bind(KEPT_PER_THREAD)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(id)
    }

    /// The result kept under `id` in `thread`, if it is still kept.
    pub async fn kept_result(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        id: i64,
    ) -> Result<Option<String>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        sqlx::query_scalar("SELECT content FROM tool_results WHERE thread_id = $1 AND id = $2")
            .bind(thread.as_str())
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query("read a kept result"))
    }

    /// The tool result a message of `thread` holds, as the thread has it: the message by its seq
    /// and the result by its place among the message's parts. Nothing of a deleted message.
    pub async fn message_result(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        seq: i64,
        part: usize,
    ) -> Result<Option<String>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let parts: Option<String> = sqlx::query_scalar(
            "SELECT parts::text FROM messages \
             WHERE thread_id = $1 AND seq = $2 AND deleted_at IS NULL",
        )
        .bind(thread.as_str())
        .bind(seq)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a message's result"))?;
        let Some(parts) = parts else { return Ok(None) };
        Ok(match decode_parts(&parts)?.into_iter().nth(part) {
            Some(MessagePart::ToolResult { text, .. }) => Some(text),
            _ => None,
        })
    }
}
