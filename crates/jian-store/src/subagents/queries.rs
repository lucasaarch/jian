//! Finding a subagent, ending it and reading the answer a run waits on.

use crate::messages::decode_parts;
use crate::threads::ThreadId;
use crate::{AgentId, Database, StoreError, TenantCtx};
use jian_core::MessagePart;
use sqlx::AssertSqlSafe;

use super::{COLUMNS, Row, Subagent, SubagentState};

impl Database {
    /// The subagent that a tool call of a run started.
    pub async fn subagent_by_call(
        &self,
        ctx: &TenantCtx,
        parent_run: &str,
        parent_call: &str,
    ) -> Result<Option<Subagent>, StoreError> {
        self.subagent_one(
            ctx,
            "parent_run = $1 AND parent_call = $2",
            &[parent_run, parent_call],
        )
        .await
    }

    /// The subagent whose thread is `thread`; `None` for a thread that is not one.
    pub async fn subagent_of_thread(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<Option<Subagent>, StoreError> {
        self.subagent_one(ctx, "child_thread = $1", &[thread.as_str()])
            .await
    }

    /// The subagent that `run` is the run of.
    pub async fn subagent_of_run(
        &self,
        ctx: &TenantCtx,
        run: &str,
    ) -> Result<Option<Subagent>, StoreError> {
        self.subagent_one(ctx, "child_run = $1", &[run]).await
    }

    /// The subagents of a thread, newest first.
    pub async fn list_subagents(
        &self,
        ctx: &TenantCtx,
        parent_thread: &ThreadId,
    ) -> Result<Vec<Subagent>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM subagents WHERE parent_thread = $1 \
             ORDER BY created_at DESC, child_thread DESC LIMIT 100"
        )))
        .bind(parent_thread.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list subagents"))?;
        rows.into_iter().map(Subagent::try_from).collect()
    }

    /// How deep `thread` sits: 0 for an ordinary thread, else its subagent's depth.
    pub async fn subagent_depth(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<i32, StoreError> {
        let mut tx = self.begin(ctx).await?;
        sqlx::query_scalar(
            "SELECT COALESCE((SELECT depth FROM subagents WHERE child_thread = $1), 0)",
        )
        .bind(thread.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query("read a thread's depth"))
    }

    /// Ends the subagent whose run is `child_run`, with the report for the parent. `None` when
    /// the run is not a subagent's or it had ended already: only the first call wins, so the
    /// report goes back once.
    pub async fn end_subagent(
        &self,
        ctx: &TenantCtx,
        child_run: &str,
        state: SubagentState,
        report: &str,
    ) -> Result<Option<Subagent>, StoreError> {
        const ACTION: &str = "end a subagent";
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "UPDATE subagents SET state = $2, report = $3, finished_at = now() \
             WHERE child_run = $1 AND state = 'running' RETURNING {COLUMNS}"
        )))
        .bind(child_run)
        .bind(state.as_str())
        .bind(report)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        row.map(Subagent::try_from).transpose()
    }

    /// Whether the subagent that a call of a run started has ended.
    pub async fn subagent_ended(
        &self,
        ctx: &TenantCtx,
        parent_run: &str,
        parent_call: &str,
    ) -> Result<bool, StoreError> {
        Ok(self
            .subagent_by_call(ctx, parent_run, parent_call)
            .await?
            .is_some_and(|sub| sub.state != SubagentState::Running))
    }

    /// Whether `run` is parked on the call `call` (it waits for an answer or a subagent).
    pub async fn run_waits_on(
        &self,
        ctx: &TenantCtx,
        run: &str,
        call: &str,
    ) -> Result<bool, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let found: Option<i32> = sqlx::query_scalar(
            "SELECT 1 FROM runs \
             WHERE id = $1 AND state = 'waiting' AND resume->>'callId' = $2",
        )
        .bind(run)
        .bind(call)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read what a run waits on"))?;
        Ok(found.is_some())
    }

    /// The last thing `agent` said in `thread`, whole: the text of its newest message that has
    /// any, every paragraph. `None` when it said nothing.
    pub async fn final_answer(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
    ) -> Result<Option<String>, StoreError> {
        self.answer_with_key(ctx, thread, agent, "").await
    }

    /// The last thing run `run` itself said in `thread`: like [`Self::final_answer`], but an
    /// older answer of the agent never stands in for a run that said nothing. `None` then.
    pub async fn run_answer(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
        run: &str,
    ) -> Result<Option<String>, StoreError> {
        // The runtime writes each of a run's messages under `run:<id>:<step>:<half>`.
        self.answer_with_key(ctx, thread, agent, &format!("run:{run}:"))
            .await
    }

    /// What run `run` last called `tool` with in `thread`, as JSON text.
    pub async fn run_call(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
        run: &str,
        tool: &str,
    ) -> Result<Option<String>, StoreError> {
        let key = format!("run:{run}:");
        let messages = self.newest_parts(ctx, thread, agent, &key).await?;
        Ok(messages.into_iter().flatten().find_map(|part| match part {
            MessagePart::ToolCall { name, input, .. } if name == tool => Some(input),
            _ => None,
        }))
    }

    async fn answer_with_key(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
        key_prefix: &str,
    ) -> Result<Option<String>, StoreError> {
        for parts in self.newest_parts(ctx, thread, agent, key_prefix).await? {
            let texts: Vec<String> = parts
                .into_iter()
                .filter_map(|part| match part {
                    MessagePart::Text(text) if !text.trim().is_empty() => Some(text),
                    _ => None,
                })
                .collect();
            if !texts.is_empty() {
                return Ok(Some(texts.join("\n\n")));
            }
        }
        Ok(None)
    }

    /// The agent's newest messages in `thread` whose key starts with `key_prefix`, newest first.
    async fn newest_parts(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
        key_prefix: &str,
    ) -> Result<Vec<Vec<MessagePart>>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT parts::text FROM messages \
             WHERE thread_id = $1 AND author_agent = $2 AND deleted_at IS NULL \
             AND ($3 = '' OR starts_with(client_key, $3)) \
             ORDER BY seq DESC LIMIT 20",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .bind(key_prefix)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read an agent's last answer"))?;
        rows.iter()
            .map(|parts| Ok(decode_parts(parts)?.into_iter().collect()))
            .collect()
    }
}
