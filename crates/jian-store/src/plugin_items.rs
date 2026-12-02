//! What every plugin shares about the items of its service: threads started from an item, and the
//! claims that make a piece of work happen once.
//!
//! A link is a row of `plugin_item_threads`: the plugin's own `kind` and `item_id` (encoded as the
//! plugin says, matched without regard to case) and a thread. It is read from an item to its
//! threads, which is where an event about the item is sent; the agent of a thread is the one that
//! is in it. A claim is a row of `plugin_claims`.

use crate::connectors::ConnectorAccountId;
use crate::threads::{Who, clean_title, insert_participant};
use crate::tokens::random_id;
use crate::{AgentId, Database, StoreError, TenantCtx, Thread, ThreadId};

/// A thread linked to an item.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginThreadLink {
    /// The thread.
    pub thread: ThreadId,
    /// The account the item is read through.
    pub account: ConnectorAccountId,
    /// The agent in the thread.
    pub agent: AgentId,
    /// What the item is, in the plugin's words.
    pub kind: String,
    /// Which one it is, as the plugin encodes it.
    pub item_id: String,
}

#[derive(sqlx::FromRow)]
struct Row {
    thread_id: String,
    account_id: String,
    agent_id: String,
    kind: String,
    item_id: String,
}

impl Database {
    /// Links a thread to an item of `plugin`.
    pub async fn link_plugin_thread(
        &self,
        ctx: &TenantCtx,
        plugin: &str,
        link: &PluginThreadLink,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "link a thread to an item";
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "INSERT INTO plugin_item_threads (plugin, account_id, kind, item_id, thread_id) \
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(plugin)
        .bind(link.account.as_str())
        .bind(&link.kind)
        .bind(&link.item_id)
        .bind(link.thread.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// The direct thread `agent` has about the item: the one already linked, or a new one
    /// with `title`, linked in the same step. `true` when it was made now. The lookup, the thread
    /// and the link happen in one transaction under a lock on the agent and the item, so however
    /// many ask at once there is one. `None` when the agent does not exist or is archived.
    ///
    /// # Errors
    ///
    /// [`StoreError`] for an invalid title or a failed query.
    pub async fn open_plugin_item_thread(
        &self,
        ctx: &TenantCtx,
        plugin: &str,
        (account, agent): (&ConnectorAccountId, &AgentId),
        (kind, item_id): (&str, &str),
        title: &str,
    ) -> Result<Option<(Thread, bool)>, StoreError> {
        const ACTION: &str = "open the thread of an item";
        let title = clean_title(Some(title))?;
        if !self.live_agent(ctx, agent).await? {
            return Ok(None);
        }
        let mut tx = self.begin(ctx).await?;
        let key = format!(
            "item_thread:{plugin}:{}:{}:{}:{}",
            account.as_str(),
            kind,
            item_id.to_lowercase(),
            agent.as_str()
        );
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(&key)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        let existing: Option<String> = sqlx::query_scalar(
            "SELECT l.thread_id FROM plugin_item_threads l \
             JOIN thread_participants p ON p.thread_id = l.thread_id \
                 AND p.agent_id = $5 AND p.left_at IS NULL \
             WHERE l.plugin = $1 AND l.account_id = $2 AND l.kind = $3 \
                 AND lower(l.item_id) = lower($4) \
             ORDER BY l.created_at, l.thread_id LIMIT 1",
        )
        .bind(plugin)
        .bind(account.as_str())
        .bind(kind)
        .bind(item_id)
        .bind(agent.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let (id, made) = if let Some(id) = existing {
            (id, false)
        } else {
            let id = random_id("thr_")?;
            sqlx::query(
                "INSERT INTO threads (id, kind, title, owner_started) VALUES ($1, 'dm', $2, true)",
            )
            .bind(&id)
            .bind(&title)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
            insert_participant(&mut tx, &id, &Who::Agent(agent.clone())).await?;
            sqlx::query(
                "INSERT INTO plugin_item_threads (plugin, account_id, kind, item_id, thread_id) \
                 VALUES ($1, $2, $3, $4, $5)",
            )
            .bind(plugin)
            .bind(account.as_str())
            .bind(kind)
            .bind(item_id)
            .bind(&id)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
            (id, true)
        };
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(self
            .thread(ctx, &ThreadId::new(id))
            .await?
            .map(|thread| (thread, made)))
    }

    /// The threads linked to one item, oldest first, whoever may see them. A thread with
    /// several agents is listed once for each.
    pub async fn plugin_threads_of(
        &self,
        ctx: &TenantCtx,
        plugin: &str,
        account: &ConnectorAccountId,
        (kind, item_id): (&str, &str),
    ) -> Result<Vec<PluginThreadLink>, StoreError> {
        const ACTION: &str = "read the threads of an item";
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT l.thread_id, l.account_id, p.agent_id, l.kind, l.item_id \
             FROM plugin_item_threads l \
             JOIN thread_participants p ON p.thread_id = l.thread_id \
                 AND p.agent_id IS NOT NULL AND p.left_at IS NULL \
             WHERE l.plugin = $1 AND l.account_id = $2 AND l.kind = $3 \
                 AND lower(l.item_id) = lower($4) \
             ORDER BY l.created_at, l.thread_id, p.id",
        )
        .bind(plugin)
        .bind(account.as_str())
        .bind(kind)
        .bind(item_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(rows
            .into_iter()
            .map(|row| PluginThreadLink {
                thread: ThreadId::new(row.thread_id),
                account: ConnectorAccountId::new(row.account_id),
                agent: AgentId::new(row.agent_id),
                kind: row.kind,
                item_id: row.item_id,
            })
            .collect())
    }

    /// Takes the claim `key` of `plugin` for the account: `true` for the first to ask, `false`
    /// while it is held. An account that is not this workspace's is an error, and claims nothing.
    pub async fn claim_plugin_key(
        &self,
        ctx: &TenantCtx,
        plugin: &str,
        account: &ConnectorAccountId,
        key: &str,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "take a claim";
        let mut tx = self.begin(ctx).await?;
        let done = sqlx::query(
            "INSERT INTO plugin_claims (plugin, account_id, key) VALUES ($1, $2, $3) \
             ON CONFLICT DO NOTHING",
        )
        .bind(plugin)
        .bind(account.as_str())
        .bind(key)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(done.rows_affected() == 1)
    }

    /// Gives a claim back, so that it may be taken again.
    pub async fn release_plugin_key(
        &self,
        ctx: &TenantCtx,
        plugin: &str,
        account: &ConnectorAccountId,
        key: &str,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "give back a claim";
        let mut tx = self.begin(ctx).await?;
        sqlx::query("DELETE FROM plugin_claims WHERE plugin = $1 AND account_id = $2 AND key = $3")
            .bind(plugin)
            .bind(account.as_str())
            .bind(key)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }
}
