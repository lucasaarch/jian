//! What a run records as it goes, and asking it to stop.

use crate::threads::ThreadId;
use crate::{Database, StoreError, TenantCtx};
use sqlx::AssertSqlSafe;
use tokio::sync::broadcast;

use super::{RUN_COLUMNS, Run, RunRow, STOP_CHANNEL};

impl Database {
    /// Writes down one model call: one more step, its `tokens`, and the newest message read.
    pub async fn record_run_step(
        &self,
        ctx: &TenantCtx,
        id: &str,
        tokens: u64,
        seen_seq: i64,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "record a run's step";
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE runs SET steps = steps + 1, tokens = tokens + $2, \
             seen_seq = GREATEST(seen_seq, $3), updated_at = now() WHERE id = $1",
        )
        .bind(id)
        .bind(i64::try_from(tokens).unwrap_or(i64::MAX))
        .bind(seen_seq)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// Writes down that the run woke a machine and for how long it has been awake.
    pub async fn record_run_machine(
        &self,
        ctx: &TenantCtx,
        id: &str,
        machine_ms: u64,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "record a run's machine time";
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE runs SET used_machine = true, machine_ms = $2, updated_at = now() \
             WHERE id = $1",
        )
        .bind(id)
        .bind(i64::try_from(machine_ms).unwrap_or(i64::MAX))
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// Asks for the stop of a run of `thread`. A run that has not started stops at once. `None`
    /// when the thread has no such run; else the run as it is after.
    pub async fn request_run_stop(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        id: &str,
    ) -> Result<Option<Run>, StoreError> {
        const ACTION: &str = "stop a run";
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE runs SET stop_requested = true, updated_at = now(), \
             state = CASE WHEN state IN ('queued', 'waiting') \
                 THEN 'stopped' ELSE state END, \
             finished_at = CASE WHEN state IN ('queued', 'waiting') \
                 THEN now() ELSE finished_at END, \
             resume = CASE WHEN state = 'waiting' THEN NULL ELSE resume END \
             WHERE id = $1 AND thread_id = $2 AND state NOT IN ('done', 'failed', 'stopped')",
        )
        .bind(id)
        .bind(thread.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let row: Option<RunRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {RUN_COLUMNS} FROM runs WHERE id = $1 AND thread_id = $2"
        )))
        .bind(id)
        .bind(thread.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if row.is_some() {
            // Delivered when the transaction commits, so whoever hears it finds the request.
            sqlx::query("SELECT pg_notify($1, $2)")
                .bind(STOP_CHANNEL)
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        }
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        if row.is_some() {
            // The run may be this process's, which need not wait for its own notification.
            let _ = self.stops.send(id.to_owned());
        }
        row.map(Run::try_from).transpose()
    }

    /// Hears the id of each run a stop is asked for from now on: in this process at once, and on
    /// any other instance while this one waits on [`JobWakeups`](crate::JobWakeups). It is a hint
    /// and nothing else: it can be lost, and anyone who may notify can make one up, so a run looks
    /// at [`run_stop_requested`](Self::run_stop_requested), as its own tenant, before it stops.
    pub fn run_stop_notices(&self) -> broadcast::Receiver<String> {
        self.stops.subscribe()
    }

    /// Whether a stop was asked for.
    pub async fn run_stop_requested(&self, ctx: &TenantCtx, id: &str) -> Result<bool, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let asked: Option<bool> =
            sqlx::query_scalar("SELECT stop_requested FROM runs WHERE id = $1")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query("read a run's stop"))?;
        Ok(asked.unwrap_or(false))
    }
}
