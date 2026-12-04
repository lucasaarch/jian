//! The threads a channel opens and the chat behind a thread.

use crate::agents::AgentId;
use crate::tokens::random_id;
use crate::{Database, StoreError, TenantCtx, ThreadId};

use super::ChannelAccount;

impl Database {
    /// The thread of a chat of this account, made on the first message. One chat is one thread
    /// for good (`threads_channel_origin`): a message that comes after a restart, or twice,
    /// finds the same conversation. The agent and the person outside are its participants.
    pub async fn open_channel_thread(
        &self,
        ctx: &TenantCtx,
        account: &ChannelAccount,
        chat: &str,
        title: &str,
        contact: (&str, &str),
    ) -> Result<ThreadId, StoreError> {
        const ACTION: &str = "open a channel thread";
        let mut tx = self.begin(ctx).await?;
        let made: Option<String> = sqlx::query_scalar(
            "INSERT INTO threads (id, kind, title, origin_agent_id, origin_channel, \
                origin_external_id) \
             VALUES ($1, 'channel', $2, $3, $4, $5) \
             ON CONFLICT (origin_agent_id, origin_channel, origin_external_id) \
                WHERE kind = 'channel' DO NOTHING RETURNING id",
        )
        .bind(random_id("thr_")?)
        .bind(title)
        .bind(account.agent.as_str())
        .bind(&account.provider)
        .bind(chat)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let id = if let Some(id) = made {
            sqlx::query("INSERT INTO thread_participants (thread_id, agent_id) VALUES ($1, $2)")
                .bind(&id)
                .bind(account.agent.as_str())
                .execute(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
            sqlx::query(
                "INSERT INTO thread_participants (thread_id, external_id, external_label) \
                 VALUES ($1, $2, $3)",
            )
            .bind(&id)
            .bind(contact.0)
            .bind(contact.1)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
            id
        } else {
            sqlx::query_scalar(
                "SELECT id FROM threads WHERE kind = 'channel' AND origin_agent_id = $1 \
                 AND origin_channel = $2 AND origin_external_id = $3",
            )
            .bind(account.agent.as_str())
            .bind(&account.provider)
            .bind(chat)
            .fetch_one(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?
        };
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(ThreadId::new(id))
    }

    /// The agent, provider and chat a channel thread is carried on, when it is one.
    pub async fn channel_chat_of_thread(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<Option<(AgentId, String, String)>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<(String, String, String)> = sqlx::query_as(
            "SELECT origin_agent_id, origin_channel, origin_external_id FROM threads \
             WHERE id = $1 AND kind = 'channel'",
        )
        .bind(thread.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read the chat of a thread"))?;
        Ok(row.map(|(agent, provider, chat)| (AgentId::new(agent), provider, chat)))
    }
}
