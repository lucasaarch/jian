//! Starting a run, answering it and moving it between states.

use crate::threads::ThreadId;
use crate::{AgentId, Database, StoreError, TenantCtx};
use sqlx::AssertSqlSafe;

use super::{
    ACTIVE, MAX_CURRENT_RUNS, RUN_COLUMNS, Run, RunOrigin, RunRow, RunState, START, begin_run, clip,
};

impl Database {
    /// Whether the owner starts and stops runs in the thread: `None` when there is no such
    /// thread, else whether they write in it (not in a channel's).
    pub async fn can_use_thread(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<Option<bool>, StoreError> {
        Ok(self
            .thread_access(ctx, thread)
            .await?
            .map(|(_, inside)| inside))
    }

    /// Starts a run of `agent` in `thread`, or returns the active one: a thread and agent have
    /// one at a time. The `bool` is whether this call made it. A run that was made is queued; the
    /// caller enqueues its job. A `Message` origin also gives the thread's open objective its
    /// idle count back, whether or not it made the run.
    pub async fn start_run(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
        trigger_seq: i64,
        origin: RunOrigin,
    ) -> Result<(Run, bool), StoreError> {
        let mut tx = self.begin(ctx).await?;
        let (row, created) = begin_run(&mut tx, thread, agent, trigger_seq, origin).await?;
        tx.commit().await.map_err(StoreError::query(START))?;
        Ok((Run::try_from(row)?, created))
    }

    /// The run that answers the owner's message `seq`, for a caller that may ask more than once:
    /// one that was made for it or has read it, whatever became of it since, or else what
    /// [`start_run`](Self::start_run) gives. The thread's row is locked, so of callers that ask
    /// together one makes the run and the rest are given it, even if it has ended by then.
    pub async fn answer_message(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
        seq: i64,
    ) -> Result<(Run, bool), StoreError> {
        let mut tx = self.begin(ctx).await?;
        sqlx::query("SELECT 1 FROM threads WHERE id = $1 FOR UPDATE")
            .bind(thread.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(START))?;
        let known: Option<RunRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {RUN_COLUMNS} FROM runs WHERE thread_id = $1 AND agent_id = $2 \
               AND (trigger_seq >= $3 OR seen_seq >= $3) ORDER BY seq LIMIT 1"
        )))
        .bind(thread.as_str())
        .bind(agent.as_str())
        .bind(seq)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(START))?;
        if let Some(row) = known {
            return Ok((row.try_into()?, false));
        }
        let origin = RunOrigin::Message;
        let (row, created) = begin_run(&mut tx, thread, agent, seq, origin).await?;
        tx.commit().await.map_err(StoreError::query(START))?;
        Ok((Run::try_from(row)?, created))
    }

    /// One run of `thread`.
    pub async fn run(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        id: &str,
    ) -> Result<Option<Run>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<RunRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {RUN_COLUMNS} FROM runs WHERE id = $1 AND thread_id = $2"
        )))
        .bind(id)
        .bind(thread.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a run"))?;
        row.map(Run::try_from).transpose()
    }

    /// One run by id alone: what the job that carries it reads.
    pub async fn run_by_id(&self, ctx: &TenantCtx, id: &str) -> Result<Option<Run>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<RunRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {RUN_COLUMNS} FROM runs WHERE id = $1"
        )))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a run"))?;
        row.map(Run::try_from).transpose()
    }

    /// The newest runs of a thread, newest first.
    pub async fn list_runs(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        limit: u32,
    ) -> Result<Vec<Run>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<RunRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {RUN_COLUMNS} FROM runs WHERE thread_id = $1 ORDER BY seq DESC LIMIT $2"
        )))
        .bind(thread.as_str())
        .bind(i64::from(limit.clamp(1, 100)))
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list runs"))?;
        rows.into_iter().map(Run::try_from).collect()
    }

    /// How it goes in every thread of the home: the newest run of each agent there, where it is
    /// still going or failed. The ones still going first, at most [`MAX_CURRENT_RUNS`].
    pub async fn current_runs(&self, ctx: &TenantCtx) -> Result<Vec<Run>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<RunRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {RUN_COLUMNS} FROM runs \
             WHERE (state IN {ACTIVE} OR (state = 'failed' AND NOT EXISTS (SELECT 1 FROM runs n \
                    WHERE n.thread_id = runs.thread_id AND n.agent_id = runs.agent_id \
                    AND n.seq > runs.seq))) \
               AND EXISTS (SELECT 1 FROM threads t WHERE t.id = runs.thread_id \
                    AND t.archived_at IS NULL) \
             ORDER BY state IN {ACTIVE} DESC, seq DESC LIMIT {MAX_CURRENT_RUNS}"
        )))
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list the current runs"))?;
        rows.into_iter().map(Run::try_from).collect()
    }

    /// Moves a run to `state`, never out of an ended one. `false` when it had ended or was not
    /// there. An error is kept only with `failed`.
    pub async fn set_run_state(
        &self,
        ctx: &TenantCtx,
        id: &str,
        state: RunState,
        error: Option<&str>,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "change a run's state";
        let mut tx = self.begin(ctx).await?;
        let changed = sqlx::query(
            "UPDATE runs SET state = $2, error = COALESCE($3, error), updated_at = now(), \
             finished_at = CASE WHEN $4 THEN now() ELSE finished_at END, \
             resume = CASE WHEN $4 THEN NULL ELSE resume END \
             WHERE id = $1 AND state NOT IN ('done', 'failed', 'stopped')",
        )
        .bind(id)
        .bind(state.as_str())
        .bind(error.map(clip))
        .bind(state.is_terminal())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(changed == 1)
    }

    /// Parks a running run on a call: it becomes `waiting` with `resume` (JSON
    /// text) to go on from, and its worker may let go. `false` when it was not running (it was
    /// stopped meanwhile).
    pub async fn pause_run(
        &self,
        ctx: &TenantCtx,
        id: &str,
        resume: &str,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "pause a run";
        let mut tx = self.begin(ctx).await?;
        let changed = sqlx::query(
            "UPDATE runs SET state = 'waiting', resume = $2::jsonb, updated_at = now() \
             WHERE id = $1 AND state = 'running'",
        )
        .bind(id)
        .bind(resume)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(changed == 1)
    }

    /// Takes a run that waits on the call `call_id` back to `running`, for the worker that goes
    /// on with it. `false` when it does not wait on that call any more: another worker took it,
    /// it was stopped, or it waits on a later call. Only one of any number of callers gets
    /// `true`.
    pub async fn resume_run(
        &self,
        ctx: &TenantCtx,
        id: &str,
        call_id: &str,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "resume a run";
        let mut tx = self.begin(ctx).await?;
        let changed = sqlx::query(
            "UPDATE runs SET state = 'running', updated_at = now() \
             WHERE id = $1 AND state = 'waiting' AND resume->>'callId' = $2",
        )
        .bind(id)
        .bind(call_id)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(changed == 1)
    }

    /// Takes a queued run for a worker. `false` when it is not queued any more.
    pub async fn claim_run(&self, ctx: &TenantCtx, id: &str) -> Result<bool, StoreError> {
        const ACTION: &str = "claim a run";
        let mut tx = self.begin(ctx).await?;
        let changed = sqlx::query(
            "UPDATE runs SET state = 'running', updated_at = now() \
             WHERE id = $1 AND state = 'queued'",
        )
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(changed == 1)
    }
}
