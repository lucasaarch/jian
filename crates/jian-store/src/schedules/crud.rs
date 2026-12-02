//! Creating, reading, changing and deleting schedules.

use crate::machines::{MAX_PAGE, Page};
use crate::memories::at;
use crate::threads::ThreadId;
use crate::tokens::random_id;
use crate::{AgentId, Database, StoreError, TenantCtx};
use jian_core::is_time_zone;
use sqlx::AssertSqlSafe;

use super::{
    COLUMNS, MAX_SCHEDULES_PER_AGENT, NewSchedule, Row, Schedule, ScheduleId, SchedulePatch,
    Timing, When, instruction_of, name_of, next_of, timing,
};

impl Database {
    /// Makes a schedule for `agent`. A one-shot must be in the future; a cron must be valid, no
    /// more often than every 5 minutes, and fire at least once in the next years.
    pub async fn create_schedule(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        new: &NewSchedule,
        now_ms: i64,
    ) -> Result<Schedule, StoreError> {
        const ACTION: &str = "create a schedule";
        let name = name_of(&new.name)?;
        let instruction = instruction_of(&new.instruction)?;
        let zone = new.time_zone.clone().unwrap_or_else(|| "UTC".to_owned());
        let Timing { run_at, cron, next } = timing(&new.when, &zone, now_ms)?;
        let id = random_id("sch_")?;
        let mut tx = self.begin(ctx).await?;
        let held: i64 = sqlx::query_scalar("SELECT count(*) FROM schedules WHERE agent_id = $1")
            .bind(agent.as_str())
            .fetch_one(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        if held >= MAX_SCHEDULES_PER_AGENT {
            return Err(StoreError::InvalidWorkspace(
                "an agent has at most 50 schedules",
            ));
        }
        let run_at_sql = format!(
            "CASE WHEN $6::bigint IS NULL THEN NULL ELSE {} END",
            at("$6")
        );
        let row: Row = sqlx::query_as(AssertSqlSafe(format!(
            "INSERT INTO schedules AS s (id, agent_id, thread_id, name, instruction, run_at, cron, \
                time_zone, next_run_at) \
             VALUES ($1, $2, $3, $4, $5, {run_at_sql}, $7, $8, {next_sql}) RETURNING {COLUMNS}",
            next_sql = at("$9"),
        )))
        .bind(&id)
        .bind(agent.as_str())
        .bind(new.thread.as_ref().map(ThreadId::as_str))
        .bind(name)
        .bind(instruction)
        .bind(run_at)
        .bind(cron)
        .bind(zone)
        .bind(next)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(row.into())
    }

    /// One schedule of `agent`.
    pub async fn schedule(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        id: &ScheduleId,
    ) -> Result<Option<Schedule>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM schedules s WHERE s.agent_id = $1 AND s.id = $2"
        )))
        .bind(agent.as_str())
        .bind(id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a schedule"))?;
        Ok(row.map(Schedule::from))
    }

    /// The schedules of `agent`, oldest first.
    pub async fn list_schedules(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        after: Option<i64>,
        limit: u32,
    ) -> Result<Page<Schedule>, StoreError> {
        let limit = i64::from(limit.clamp(1, MAX_PAGE));
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM schedules s WHERE s.agent_id = $1 AND s.seq > COALESCE($2, 0) \
             ORDER BY s.seq LIMIT $3"
        )))
        .bind(agent.as_str())
        .bind(after)
        .bind(limit + 1)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list schedules"))?;
        let more = i64::try_from(rows.len()).is_ok_and(|n| n > limit);
        let items: Vec<Schedule> = rows
            .into_iter()
            .take(usize::try_from(limit).unwrap_or(usize::MAX))
            .map(Schedule::from)
            .collect();
        let next = if more {
            items.last().map(|s| s.seq)
        } else {
            None
        };
        Ok(Page { items, next })
    }

    /// Changes a schedule of `agent`. Turning a repeating one on gives it its next time from
    /// `now_ms`; a one-shot that has fired (or whose time has passed) cannot be turned on.
    pub async fn update_schedule(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        id: &ScheduleId,
        patch: &SchedulePatch,
        now_ms: i64,
    ) -> Result<Option<Schedule>, StoreError> {
        const ACTION: &str = "update a schedule";
        let name = patch.name.as_deref().map(name_of).transpose()?;
        let instruction = patch
            .instruction
            .as_deref()
            .map(instruction_of)
            .transpose()?;
        let mut tx = self.begin(ctx).await?;
        let current: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM schedules s WHERE s.agent_id = $1 AND s.id = $2 FOR UPDATE"
        )))
        .bind(agent.as_str())
        .bind(id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let Some(current) = current else {
            return Ok(None);
        };
        let zone = patch
            .time_zone
            .clone()
            .unwrap_or_else(|| current.time_zone.clone());
        // The zone alone moves a cron too. A one-shot is a moment, the same in every zone.
        let when = patch.when.clone().or_else(|| {
            let cron = current.cron.clone().filter(|_| patch.time_zone.is_some());
            cron.map(When::Cron)
        });
        if !is_time_zone(&zone) {
            return Err(StoreError::InvalidWorkspace("that is not a time zone"));
        }
        let timing = when.map(|when| timing(&when, &zone, now_ms)).transpose()?;
        let over = current.run_at.is_some() && current.last_run_at.is_some();
        let back = patch.when.is_some() && over && !current.enabled;
        let enabled = patch.enabled.unwrap_or(current.enabled || back);
        // Only a change to "on" or of the time computes the next time; the rest keeps what is there.
        let turned_on = enabled && !current.enabled;
        let next: Option<i64> = match (&timing, &current.cron) {
            (Some(timing), _) => Some(timing.next),
            (None, Some(cron)) if turned_on => next_of(cron, &current.time_zone, now_ms)?,
            _ => None,
        };
        if turned_on && next.is_none() {
            // A one-shot is turned on only while its time is still ahead.
            let ahead: bool = sqlx::query_scalar(AssertSqlSafe(format!(
                "SELECT COALESCE(run_at > {now}, false) FROM schedules WHERE id = $1",
                now = at("$2")
            )))
            .bind(id.as_str())
            .bind(now_ms)
            .fetch_one(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
            if !ahead {
                return Err(StoreError::InvalidWorkspace(
                    "a one-shot schedule that has run or passed cannot be turned on",
                ));
            }
        }
        let moved = timing.is_some();
        let (run_at, cron) = timing.map_or((None, None), |timing| (timing.run_at, timing.cron));
        let row: Row = sqlx::query_as(AssertSqlSafe(format!(
            "UPDATE schedules s SET name = COALESCE($3, name), instruction = COALESCE($4, instruction), \
                enabled = $5, \
                run_at = CASE WHEN NOT $8 THEN run_at \
                    WHEN $9::bigint IS NULL THEN NULL ELSE {run_at} END, \
                cron = CASE WHEN $8 THEN $10 ELSE cron END, \
                time_zone = $11, \
                next_run_at = CASE WHEN NOT $5 THEN NULL \
                    WHEN $6::bigint IS NOT NULL THEN {next} \
                    WHEN $7 THEN run_at ELSE next_run_at END, \
                last_error = CASE WHEN $7 OR $8 THEN NULL ELSE last_error END, \
                updated_at = now() \
             WHERE s.agent_id = $1 AND s.id = $2 RETURNING {COLUMNS}",
            next = at("$6"),
            run_at = at("$9"),
        )))
        .bind(agent.as_str())
        .bind(id.as_str())
        .bind(name)
        .bind(instruction)
        .bind(enabled)
        .bind(next)
        .bind(turned_on)
        .bind(moved)
        .bind(run_at)
        .bind(cron)
        .bind(zone)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(Some(row.into()))
    }

    /// Deletes a schedule of `agent`; `false` when there is none. Its inbox events stay.
    pub async fn delete_schedule(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        id: &ScheduleId,
    ) -> Result<bool, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let gone = sqlx::query("DELETE FROM schedules WHERE agent_id = $1 AND id = $2")
            .bind(agent.as_str())
            .bind(id.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query("delete a schedule"))?
            .rows_affected();
        tx.commit()
            .await
            .map_err(StoreError::query("delete a schedule"))?;
        Ok(gone > 0)
    }
}
