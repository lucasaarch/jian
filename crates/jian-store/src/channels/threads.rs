//! The threads a channel opens and the chat behind a thread.

use crate::agents::AgentId;
use crate::secrets::seal_envelope;
use crate::tokens::random_id;
use crate::{Database, StoreError, TenantCtx, ThreadId};

use super::{ChannelAccount, ChannelAccountId, LegacyChannelAccount, channel_secret_owner};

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

    /// The agent made from the old profile `legacy_id`, when that was imported.
    pub async fn agent_of_legacy(
        &self,
        ctx: &TenantCtx,
        legacy_id: &str,
    ) -> Result<Option<AgentId>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let id: Option<String> = sqlx::query_scalar("SELECT id FROM agents WHERE legacy_id = $1")
            .bind(legacy_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query("read an agent by its old id"))?;
        Ok(id.map(AgentId::new))
    }

    /// Brings one account of the old Jian: the account (`needs_pairing`, since its session
    /// cannot be carried over) and its approved contacts. The chats come with the old threads
    /// (`legacy_threads`), which already write each as a channel thread. A second run writes
    /// nothing new. A token goes in with the account, in the same transaction, so a crash never
    /// leaves an account made without it that a second run would not fix. Answers whether the
    /// account was made now.
    pub async fn import_channel_account(
        &self,
        ctx: &TenantCtx,
        legacy: &LegacyChannelAccount,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "import a channel account";
        let mut tx = self.begin(ctx).await?;
        let made: Option<String> = sqlx::query_scalar(
            "INSERT INTO channel_accounts (id, agent_id, provider, owner_address, legacy_id) \
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id",
        )
        .bind(random_id("cha_")?)
        .bind(legacy.agent.as_str())
        .bind(&legacy.provider)
        .bind(&legacy.owner_address)
        .bind(&legacy.legacy_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let id: String = sqlx::query_scalar("SELECT id FROM channel_accounts WHERE legacy_id = $1")
            .bind(&legacy.legacy_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?
            .ok_or(StoreError::Conflict(
                "that agent already has an account on this provider",
            ))?;
        if let (Some(_), Some(token)) = (&made, &legacy.token) {
            let dek = self.data_key(ctx.id()).await?;
            let owner = channel_secret_owner(&ChannelAccountId::new(&id), "token");
            let envelope = seal_envelope(
                dek.expose(),
                ctx.id().as_str(),
                &owner,
                token.expose().as_bytes(),
            )?;
            sqlx::query(
                "INSERT INTO channel_session (account_id, key, envelope) VALUES ($1, 'token', $2)",
            )
            .bind(&id)
            .bind(&envelope)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        }
        // Each approved contact becomes a `known` person with that identity. The id comes from
        // the account and the address, so a second run finds the same person and adds nothing.
        for (address, name) in &legacy.approved {
            let person: String = sqlx::query_scalar("SELECT 'per_i_' || md5($1)")
                .bind(format!("{id}:{address}"))
                .fetch_one(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
            let shown = name.as_deref().map(str::trim).filter(|n| !n.is_empty());
            sqlx::query(
                "INSERT INTO people (id, agent_id, name, role, created_by) \
                 SELECT $1, $2, $3, 'known', $4 WHERE NOT EXISTS (SELECT 1 FROM person_identities \
                 WHERE agent_id = $2 AND channel = $5 AND address = $6) ON CONFLICT DO NOTHING",
            )
            .bind(&person)
            .bind(legacy.agent.as_str())
            .bind(shown.unwrap_or(address))
            .bind("owner")
            .bind(&legacy.provider)
            .bind(address)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
            sqlx::query(
                "INSERT INTO person_identities (agent_id, channel, address, person_id, display_name) \
                 SELECT $1, $2, $3, $4, $5 WHERE EXISTS (SELECT 1 FROM people WHERE id = $4) \
                 ON CONFLICT DO NOTHING",
            )
            .bind(legacy.agent.as_str())
            .bind(&legacy.provider)
            .bind(address)
            .bind(&person)
            .bind(name)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        }
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(made.is_some())
    }
}
