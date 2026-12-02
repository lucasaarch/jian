//! Writing messages: the owner's, an agent's, the system's and someone outside.

use crate::threads::ThreadId;
use crate::{AgentId, Database, StoreError, TenantCtx};
use jian_core::{MessagePart, MessageParts};

use super::MessageId;
use super::append::{Append, agents_in, append};
use super::{Author, MAX_CLIENT_KEY, MessageAppended, NewMessage, Posted};

fn clean_key(key: Option<String>) -> Result<Option<String>, StoreError> {
    match key {
        Some(key) if key.is_empty() || key.len() > MAX_CLIENT_KEY => Err(
            StoreError::InvalidWorkspace("a client key is 1 to 200 bytes"),
        ),
        other => Ok(other),
    }
}

impl Database {
    /// Writes a message by the owner. `None` when there is no such thread;
    /// [`StoreError::Denied`] for a channel's, which only its agent writes in.
    pub async fn post_message(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        new: NewMessage,
    ) -> Result<Option<Posted>, StoreError> {
        let key = clean_key(new.client_key)?;
        match self.thread_access(ctx, thread).await? {
            None => return Ok(None),
            Some((_, false)) => {
                return Err(StoreError::Denied(
                    "a channel's conversation is read here, and written only by its agent",
                ));
            }
            Some((_, true)) => {}
        }
        self.write(
            ctx,
            &Author::Owner,
            thread,
            new.parts.as_slice(),
            new.reply_to.as_ref(),
            key.as_deref(),
        )
        .await
    }

    /// Writes a message as an agent. There is no route for this: only the agent loop (LUC-78)
    /// calls it, from the process that runs the agent. The agent must be in the thread, else
    /// `None`. The same `client_key` twice is one message, so a retried run does not post twice.
    pub async fn post_agent_message(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
        parts: MessageParts,
        client_key: Option<String>,
    ) -> Result<Option<Posted>, StoreError> {
        let key = clean_key(client_key)?;
        let mut tx = self.begin(ctx).await?;
        let inside: Option<i32> = sqlx::query_scalar(
            "SELECT 1 FROM thread_participants \
             WHERE thread_id = $1 AND agent_id = $2 AND left_at IS NULL",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("check an agent's place in a thread"))?;
        drop(tx);
        if inside.is_none() {
            return Ok(None);
        }
        self.write(
            ctx,
            &Author::Agent(agent.clone()),
            thread,
            parts.as_slice(),
            None,
            key.as_deref(),
        )
        .await
    }

    /// Writes a message as Jian itself, which no person or agent wrote: a subagent's report in
    /// the thread that asked for it. The same `client_key` twice is one message.
    pub async fn post_system_message(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        parts: MessageParts,
        client_key: Option<String>,
    ) -> Result<Option<Posted>, StoreError> {
        let key = clean_key(client_key)?;
        self.write(
            ctx,
            &Author::System,
            thread,
            parts.as_slice(),
            None,
            key.as_deref(),
        )
        .await
    }

    /// Writes what someone outside the home said, in the thread of their chat. Only the
    /// channel intake calls it: the thread's participants are not asked, because the chat is the
    /// door. The same `client_key` twice is one message.
    pub async fn post_external_message(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        who: (&str, &str),
        parts: MessageParts,
        client_key: Option<String>,
    ) -> Result<Option<Posted>, StoreError> {
        let key = clean_key(client_key)?;
        let author = Author::External {
            id: who.0.to_owned(),
            label: who.1.to_owned(),
        };
        self.write(ctx, &author, thread, parts.as_slice(), None, key.as_deref())
            .await
    }

    async fn write(
        &self,
        ctx: &TenantCtx,
        author: &Author,
        thread: &ThreadId,
        parts: &[MessagePart],
        reply_to: Option<&MessageId>,
        client_key: Option<&str>,
    ) -> Result<Option<Posted>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let posted = append(
            &mut tx,
            &Append {
                thread,
                author,
                parts,
                reply_to,
                client_key,
                created_at: None,
                legacy_id: None,
            },
        )
        .await?;
        let agents = match &posted {
            Some(posted) if posted.created => agents_in(&mut tx, thread).await?,
            _ => Vec::new(),
        };
        if let Some(posted) = &posted
            && posted.created
        {
            let by_person = matches!(author, Author::Owner);
            let id = &posted.message.id;
            crate::attachments::claim(&mut tx, thread, by_person, id, parts).await?;
            // In the message's transaction, so a message and the events it makes stand or fall
            // together.
            crate::agents::events::record_message_events(&mut tx, &posted.message, &agents).await?;
        }
        tx.commit()
            .await
            .map_err(StoreError::query("write a message"))?;
        if let Some(posted) = &posted
            && !agents.is_empty()
        {
            self.observer.message_appended(&MessageAppended {
                tenant: ctx.id().clone(),
                thread: thread.clone(),
                message: posted.message.id.clone(),
                seq: posted.message.seq,
                author: posted.message.author.kind(),
                agents,
            });
        }
        Ok(posted)
    }
}
