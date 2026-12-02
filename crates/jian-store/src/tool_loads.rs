//! The tools an agent keeps loaded in a thread: which, and from which message on.
//!
//! Like the other calls a run makes, these take no caller. A load is the agent's and the
//! thread's: another agent of the thread has its own, and neither sees the other's.

use crate::{AgentId, Database, StoreError, TenantCtx, ThreadId};

/// The newest message a summary covered before the latest one. A load used no later than it went
/// a whole stretch between two summaries without use, and is over. 0 with fewer than two.
const FLOOR: &str = "COALESCE((SELECT upto_seq FROM thread_checkpoints WHERE thread_id = $1 \
                     ORDER BY upto_seq DESC OFFSET 1 LIMIT 1), 0)";

/// A tool a thread's agent keeps loaded.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToolLoad {
    /// The name the model calls it by.
    pub name: String,
    /// The message whose call loaded it.
    pub seq: i64,
}

impl Database {
    /// What `agent` keeps loaded in `thread`, in the order it was loaded. It names what was
    /// loaded then: a run leaves out what it does not have now.
    pub async fn tool_loads(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
    ) -> Result<Vec<ToolLoad>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<(String, i64)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT name, seq FROM tool_loads \
             WHERE thread_id = $1 AND agent_id = $2 AND used_seq > {FLOOR} \
             ORDER BY seq, ord, name"
        )))
        .bind(thread.as_str())
        .bind(agent.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read the loaded tools"))?;
        Ok(rows
            .into_iter()
            .map(|(name, seq)| ToolLoad { name, seq })
            .collect())
    }

    /// Records that the message `seq` loaded `names`, in that order. One that is loaded already
    /// keeps its place, or the model would be shown it somewhere else than before. Does nothing
    /// for an agent that is not in the thread.
    pub async fn add_tool_loads(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
        seq: i64,
        names: &[&str],
    ) -> Result<(), StoreError> {
        const ACTION: &str = "record loaded tools";
        let mut tx = self.begin(ctx).await?;
        // Two calls of one step load one after the other: the second goes after the first.
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO tool_loads (thread_id, agent_id, name, seq, ord, used_seq) \
             SELECT p.thread_id, p.agent_id, n.name, $3, \
                    (n.at + COALESCE((SELECT max(ord) + 1 FROM tool_loads \
                        WHERE thread_id = $1 AND agent_id = $2 AND seq = $3), 0))::integer - 1, $3 \
             FROM thread_participants p, unnest($4::text[]) WITH ORDINALITY AS n (name, at) \
             WHERE p.thread_id = $1 AND p.agent_id = $2 AND p.left_at IS NULL \
             ON CONFLICT (thread_id, agent_id, name) DO UPDATE \
             SET seq = EXCLUDED.seq, ord = EXCLUDED.ord, used_seq = EXCLUDED.used_seq \
             WHERE tool_loads.used_seq <= {FLOOR}"
        )))
        .bind(thread.as_str())
        .bind(agent.as_str())
        .bind(seq)
        .bind(names)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// Records that the message `seq` called the loaded tool `name`, which keeps it loaded
    /// through the next summary.
    pub async fn use_tool_load(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
        name: &str,
        seq: i64,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "record the use of a loaded tool";
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE tool_loads SET used_seq = $4 \
             WHERE thread_id = $1 AND agent_id = $2 AND name = $3 AND used_seq < $4",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .bind(name)
        .bind(seq)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }
}
