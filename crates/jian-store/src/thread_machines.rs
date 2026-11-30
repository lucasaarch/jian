//! Where an agent works in a conversation. A subagent works where the conversation that asked for
//! it does, until it is told otherwise.

use crate::tokens::MachineId;
use crate::{AgentId, Database, StoreError, TenantCtx, ThreadId};

/// Where the commands and the files of an agent in a conversation are.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ThreadMachine {
    /// The gateway's own machine, where the deploy allows it.
    Gateway,
    /// A connected machine of the workspace.
    Machine(MachineId),
}

impl Database {
    /// Where `agent` was told to work in `thread`, or in the conversation that is at the root of it
    /// when it is a subagent's. `None` is the deploy's default.
    pub async fn thread_machine(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
    ) -> Result<Option<ThreadMachine>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Option<String>> = sqlx::query_scalar(
            "WITH RECURSIVE up (thread, level) AS ( \
                SELECT $1::text, 0 \
                UNION ALL SELECT s.parent_thread, up.level + 1 FROM up \
                JOIN subagents s ON s.child_thread = up.thread WHERE up.level < 10) \
             SELECT m.machine_id FROM up JOIN thread_machines m ON m.thread_id = up.thread \
             WHERE m.agent_id = $2 ORDER BY up.level LIMIT 1",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read where an agent works"))?;
        Ok(row.map(|id| {
            id.map_or(ThreadMachine::Gateway, |id| {
                ThreadMachine::Machine(MachineId::new(id))
            })
        }))
    }

    /// Tells `agent` where to work in `thread`. Whether the deploy has that machine is the caller's
    /// to check.
    pub async fn set_thread_machine(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
        machine: &ThreadMachine,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "set where an agent works";
        let id = match machine {
            ThreadMachine::Gateway => None,
            ThreadMachine::Machine(id) => Some(id.as_str()),
        };
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "INSERT INTO thread_machines (thread_id, agent_id, machine_id) VALUES ($1, $2, $3) \
             ON CONFLICT (thread_id, agent_id) DO UPDATE SET machine_id = $3, updated_at = now()",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// Whether everyone in `thread` is who made `agent`: a conversation in which what is asked of
    /// it is asked by somebody who may say on which machine it works. A chat of an outside app
    /// never is.
    pub async fn only_its_maker_is_there(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
    ) -> Result<bool, StoreError> {
        let mut tx = self.begin(ctx).await?;
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM threads t JOIN agents a ON a.id = $2 \
               WHERE t.id = $1 AND t.kind <> 'channel' \
               AND EXISTS (SELECT 1 FROM thread_participants p WHERE p.thread_id = t.id \
                   AND p.left_at IS NULL AND p.account_id = a.created_by) \
               AND NOT EXISTS (SELECT 1 FROM thread_participants p WHERE p.thread_id = t.id \
                   AND p.left_at IS NULL AND (p.external_id IS NOT NULL \
                     OR p.account_id <> a.created_by OR p.agent_id <> a.id)))",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query("read who is in a conversation"))
    }
}
