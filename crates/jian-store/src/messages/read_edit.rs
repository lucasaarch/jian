//! Reading a thread's messages and editing or deleting the owner's own.

use crate::machines::MAX_PAGE;
use crate::threads::ThreadId;
use crate::{Database, StoreError, TenantCtx};
use jian_core::{MessagePart, MessageParts};
use sqlx::AssertSqlSafe;

use super::MessageId;
use super::parts::{decode_parts, encode_parts};
use super::{MESSAGE_COLUMNS, Message, MessagePage, Row, Window};

impl Database {
    /// The messages of a thread, oldest first within the page. `None` when there is no such
    /// thread.
    pub async fn list_messages(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        window: Window,
        limit: u32,
    ) -> Result<Option<MessagePage>, StoreError> {
        if self.thread_kind(ctx, thread).await?.is_none() {
            return Ok(None);
        }
        let limit = limit.clamp(1, MAX_PAGE);
        let (cmp, order, bound) = match window {
            Window::Latest => ("<", "DESC", i64::MAX),
            Window::Before(seq) => ("<", "DESC", seq),
            Window::After(seq) => (">", "ASC", seq),
        };
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m \
             WHERE m.thread_id = $1 AND m.seq {cmp} $2 ORDER BY m.seq {order} LIMIT $3"
        )))
        .bind(thread.as_str())
        .bind(bound)
        .bind(i64::from(limit) + 1)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list messages"))?;
        let mut items = rows
            .into_iter()
            .map(Message::try_from)
            .collect::<Result<Vec<_>, _>>()?;
        let more = items.len() > limit as usize;
        items.truncate(limit as usize);
        if order == "DESC" {
            items.reverse();
        }
        let edge = if order == "DESC" {
            items.first()
        } else {
            items.last()
        };
        let next = if more { edge.map(|m| m.seq) } else { None };
        Ok(Some(MessagePage { items, next }))
    }

    /// Edits a message a person wrote. `None` when the thread or message is not there (or was
    /// deleted); [`StoreError::Denied`] for an agent's or someone outside's message.
    pub async fn edit_message(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        id: &MessageId,
        parts: &MessageParts,
    ) -> Result<Option<Message>, StoreError> {
        self.change_own(ctx, thread, id, Some(parts)).await
    }

    /// Deletes a message a person wrote; same answers as
    /// [`edit_message`](Database::edit_message). Deleting twice is `None` the second time.
    pub async fn delete_message(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        id: &MessageId,
    ) -> Result<Option<Message>, StoreError> {
        self.change_own(ctx, thread, id, None).await
    }

    async fn change_own(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        id: &MessageId,
        parts: Option<&MessageParts>,
    ) -> Result<Option<Message>, StoreError> {
        const ACTION: &str = "change a message";
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m \
             WHERE m.id = $1 AND m.thread_id = $2 AND m.deleted_at IS NULL FOR UPDATE"
        )))
        .bind(id.as_str())
        .bind(thread.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let Some(row) = row else {
            return Ok(None);
        };
        if row.author_kind != "member" {
            return Err(StoreError::Denied(
                "only a message a person wrote here is changed here",
            ));
        }
        // What is written again is the words: the files stay, unless all of it goes.
        let parts = match parts {
            Some(parts) => {
                let mut all = parts.as_slice().to_vec();
                let held = decode_parts(&row.parts)?;
                all.extend(
                    held.into_iter()
                        .filter(|part| matches!(part, MessagePart::File { .. })),
                );
                Some(encode_parts(&all))
            }
            None => None,
        };
        let keys = match &parts {
            Some(_) => Vec::new(),
            None => crate::attachments::forget(&mut tx, id).await?,
        };
        let updated: Row = sqlx::query_as(AssertSqlSafe(format!(
            "WITH m AS (UPDATE messages SET \
                parts = CASE WHEN $2::text IS NULL THEN '[]'::jsonb ELSE $2::jsonb END, \
                edited_at = CASE WHEN $2::text IS NULL THEN edited_at ELSE now() END, \
                deleted_at = CASE WHEN $2::text IS NULL THEN now() ELSE NULL END \
              WHERE id = $1 RETURNING *) SELECT {MESSAGE_COLUMNS} FROM m"
        )))
        .bind(id.as_str())
        .bind(parts)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.drop_blobs(ctx, &keys).await;
        Message::try_from(updated).map(Some)
    }
}
