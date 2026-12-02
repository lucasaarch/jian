//! Finding the schedules that are due, firing one, and the inbox it writes to.

use crate::machines::{MAX_PAGE, Page, iso};
use crate::memories::at;
use crate::tokens::random_id;
use crate::{AgentId, Database, StoreError, TenantCtx};
use serde_json::json;
use sqlx::AssertSqlSafe;

use super::{Due, FireRow, Fired, InboxEvent, SCHEDULE_EVENT, ScheduleId, next_of};

impl Database {
    /// The schedules of the tenant due at `now_ms`, earliest first, at most `limit`.
    pub async fn due_schedules(
        &self,
        ctx: &TenantCtx,
        now_ms: i64,
        limit: u32,
    ) -> Result<Vec<Due>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<(String, i64)> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT id, (extract(epoch FROM next_run_at) * 1000)::bigint FROM schedules \
             WHERE enabled AND next_run_at IS NOT NULL AND next_run_at <= {now} \
             ORDER BY next_run_at, seq LIMIT $2",
            now = at("$1")
        )))
        .bind(now_ms)
        .bind(i64::from(limit.clamp(1, MAX_PAGE)))
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("find due schedules"))?;
        Ok(rows
            .into_iter()
            .map(|(id, due_ms)| Due {
                id: ScheduleId::new(id),
                due_ms,
            })
            .collect())
    }

    /// Fires a schedule that was due at `due_ms`: see the module's note.
    pub async fn fire_schedule(
        &self,
        ctx: &TenantCtx,
        id: &ScheduleId,
        due_ms: i64,
        now_ms: i64,
    ) -> Result<Fired, StoreError> {
        const ACTION: &str = "fire a schedule";
        let mut tx = self.begin(ctx).await?;
        let row: Option<FireRow> = sqlx::query_as(
            "SELECT agent_id, name, instruction, cron, time_zone, enabled, \
                    (extract(epoch FROM next_run_at) * 1000)::bigint, thread_id \
                 FROM schedules WHERE id = $1 FOR UPDATE",
        )
        .bind(id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let Some((agent, name, instruction, cron, zone, enabled, next, thread)) = row else {
            return Ok(Fired::Stale);
        };
        if !enabled || next != Some(due_ms) {
            return Ok(Fired::Stale);
        }
        let payload =
            json!({ "scheduleId": id.as_str(), "name": name, "instruction": instruction });
        sqlx::query(AssertSqlSafe(format!(
            "INSERT INTO agent_inbox (id, agent_id, kind, payload, schedule_id, due_at, \
                thread_id, available_ms) \
             VALUES ($1, $2, $3, $4::text::jsonb, $5, {due}, $7, $8) ON CONFLICT DO NOTHING",
            due = at("$6")
        )))
        .bind(random_id("inb_")?)
        .bind(&agent)
        .bind(SCHEDULE_EVENT)
        .bind(payload.to_string())
        .bind(id.as_str())
        .bind(due_ms)
        .bind(thread)
        .bind(now_ms)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        // A repeating schedule goes on from now (a missed time fires once); a one-shot is done.
        let (next, error) = match cron {
            Some(cron) => match next_of(&cron, &zone, now_ms) {
                Ok(next) => (next, None),
                Err(error) => (None, Some(error.to_string())),
            },
            None => (None, None),
        };
        sqlx::query(AssertSqlSafe(format!(
            "UPDATE schedules SET next_run_at = CASE WHEN $2::bigint IS NULL THEN NULL ELSE {next} END, \
                enabled = $2::bigint IS NOT NULL, last_run_at = {now}, last_error = $3, \
                updated_at = now() WHERE id = $1",
            next = at("$2"),
            now = at("$4")
        )))
        .bind(id.as_str())
        .bind(next)
        .bind(error)
        .bind(now_ms)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(Fired::Yes)
    }

    /// An agent's inbox, oldest first; `after` is the last `seq` of the previous page.
    pub async fn inbox(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        after: Option<i64>,
        limit: u32,
    ) -> Result<Page<InboxEvent>, StoreError> {
        type InboxRow = (
            String,
            i64,
            String,
            String,
            Option<String>,
            Option<String>,
            String,
            Option<String>,
        );
        let limit = i64::from(limit.clamp(1, MAX_PAGE));
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<InboxRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT id, seq, kind, payload::text, schedule_id, {due}, {created}, {consumed} \
             FROM agent_inbox WHERE agent_id = $1 AND seq > COALESCE($2, 0) ORDER BY seq LIMIT $3",
            due = iso!("due_at"),
            created = iso!("created_at"),
            consumed = iso!("consumed_at"),
        )))
        .bind(agent.as_str())
        .bind(after)
        .bind(limit + 1)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read the inbox"))?;
        let more = i64::try_from(rows.len()).is_ok_and(|n| n > limit);
        let mut items = Vec::new();
        for (id, seq, kind, payload, schedule, due_at, created_at, consumed_at) in rows
            .into_iter()
            .take(usize::try_from(limit).unwrap_or(usize::MAX))
        {
            items.push(InboxEvent {
                id,
                seq,
                kind,
                payload: serde_json::from_str(&payload).unwrap_or_default(),
                schedule_id: schedule.map(ScheduleId::new),
                due_at,
                created_at,
                consumed_at,
            });
        }
        let next = if more {
            items.last().map(|e| e.seq)
        } else {
            None
        };
        Ok(Page { items, next })
    }
}
