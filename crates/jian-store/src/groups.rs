//! Naming, filling and putting away a group conversation. Who is in a thread is in
//! [`crate::threads`].
//!
//! A group is the owner's own room with their agents, so only a group is changed so: a direct chat
//! is an agent's home and a channel thread is the channel's. "Delete" archives: the row stays
//! (runs and messages hang on it), and no read finds it after.

use jian_core::ThreadKind;

use crate::threads::{MAX_PARTICIPANTS, Who, clean_title, insert_participant};
use crate::{AgentId, Database, StoreError, TenantCtx, Thread, ThreadId};

impl Database {
    /// `None` when there is no such thread; an error when it is not a group.
    async fn group_to_change(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<Option<()>, StoreError> {
        match self.thread_kind(ctx, thread).await? {
            None => Ok(None),
            Some(ThreadKind::Group) => Ok(Some(())),
            Some(_) => Err(StoreError::InvalidWorkspace("only a group is changed so")),
        }
    }

    /// Gives a group a new name. An empty name is refused: a group is found by it.
    pub async fn rename_group(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        title: &str,
    ) -> Result<Option<Thread>, StoreError> {
        let Some(title) = clean_title(Some(title))? else {
            return Err(StoreError::InvalidWorkspace("a group needs a name"));
        };
        if self.group_to_change(ctx, thread).await?.is_none() {
            return Ok(None);
        }
        let mut tx = self.begin(ctx).await?;
        sqlx::query("UPDATE threads SET title = $2 WHERE id = $1")
            .bind(thread.as_str())
            .bind(&title)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query("rename a group"))?;
        tx.commit()
            .await
            .map_err(StoreError::query("rename a group"))?;
        self.thread(ctx, thread).await
    }

    /// Puts a group away, and gives it back as it was left (with `archived` set). `None` when
    /// there is no such thread. From then on no read finds it.
    pub async fn archive_group(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<Option<Thread>, StoreError> {
        if self.group_to_change(ctx, thread).await?.is_none() {
            return Ok(None);
        }
        let Some(mut found) = self.thread(ctx, thread).await? else {
            return Ok(None);
        };
        let mut tx = self.begin(ctx).await?;
        sqlx::query("UPDATE threads SET archived_at = now() WHERE id = $1 AND archived_at IS NULL")
            .bind(thread.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query("put a group away"))?;
        tx.commit()
            .await
            .map_err(StoreError::query("put a group away"))?;
        found.archived = true;
        Ok(Some(found))
    }

    /// An agent joins a group. `None` when there is no such thread or agent.
    pub async fn add_group_agent(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
    ) -> Result<Option<Thread>, StoreError> {
        if self.group_to_change(ctx, thread).await?.is_none()
            || !self.live_agent(ctx, agent).await?
        {
            return Ok(None);
        }
        let mut tx = self.begin(ctx).await?;
        let (count,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM thread_participants WHERE thread_id = $1 AND left_at IS NULL",
        )
        .bind(thread.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query("count participants"))?;
        if usize::try_from(count).unwrap_or(usize::MAX) >= MAX_PARTICIPANTS {
            return Err(StoreError::InvalidWorkspace("too many participants"));
        }
        insert_participant(&mut tx, thread.as_str(), &Who::Agent(agent.clone())).await?;
        tx.commit()
            .await
            .map_err(StoreError::query("add an agent to a group"))?;
        self.thread(ctx, thread).await
    }

    /// An agent leaves a group, or is taken out. The last agent cannot leave: a group needs one.
    /// `false` when there is no such thread, or the agent is not in it.
    pub async fn remove_group_agent(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "take an agent out of a group";
        if self.group_to_change(ctx, thread).await?.is_none() {
            return Ok(false);
        }
        let mut tx = self.begin(ctx).await?;
        // The row lock keeps two requests from taking each other's last agent out.
        sqlx::query("SELECT 1 FROM threads WHERE id = $1 FOR UPDATE")
            .bind(thread.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        let (agents,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM thread_participants \
             WHERE thread_id = $1 AND agent_id IS NOT NULL AND left_at IS NULL",
        )
        .bind(thread.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if agents <= 1 {
            return Err(StoreError::InvalidWorkspace(
                "the last agent cannot leave a group",
            ));
        }
        let done = sqlx::query(
            "UPDATE thread_participants SET left_at = now() \
             WHERE thread_id = $1 AND agent_id = $2 AND left_at IS NULL",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(done > 0)
    }
}
