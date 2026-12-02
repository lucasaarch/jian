//! An agent's proactivity and the budget its wakes and runs spend.

use crate::rounds::MAX_ROUND_EVERY_HOURS;
use crate::{AgentId, Database, StoreError, TenantCtx};

use super::{
    BUDGET_WINDOW_MS, BudgetKind, BudgetLimits, KEEP_WINDOWS, MAX_BUDGET_PER_DAY, Proactivity,
    ProactivityConfig,
};

impl Database {
    /// `agent`'s mode and own limits; `suggest` and no limits when it has set none.
    pub async fn agent_proactivity(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
    ) -> Result<ProactivityConfig, StoreError> {
        type Row = (String, Option<i32>, Option<i32>, Option<i32>);
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(
            "SELECT proactivity, max_wakes_per_day, max_proactive_runs_per_day, round_every_hours \
             FROM agent_config WHERE agent_id = $1",
        )
        .bind(agent.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read an agent's proactivity"))?;
        row.map_or_else(
            || Ok(ProactivityConfig::default()),
            |(mode, wakes, runs, round_every_hours)| {
                Ok(ProactivityConfig {
                    mode: Proactivity::parse(&mode)?,
                    limits: BudgetLimits { wakes, runs },
                    round_every_hours,
                })
            },
        )
    }

    /// Sets `agent`'s mode and limits (`None` is the default). Each limit is 0 to
    /// [`MAX_BUDGET_PER_DAY`]; 0 switches that kind off.
    pub async fn set_agent_proactivity(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        config: ProactivityConfig,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "set an agent's proactivity";
        let limits = config.limits;
        let bad = |n: Option<i32>| n.is_some_and(|n| !(0..=MAX_BUDGET_PER_DAY).contains(&n));
        if bad(limits.wakes) || bad(limits.runs) {
            return Err(StoreError::InvalidWorkspace(
                "a budget limit is 0 to 1000 per day",
            ));
        }
        if config
            .round_every_hours
            .is_some_and(|n| !(0..=MAX_ROUND_EVERY_HOURS).contains(&n))
        {
            return Err(StoreError::InvalidWorkspace(
                "the hours between rounds are 0 to 168",
            ));
        }
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "INSERT INTO agent_config \
                 (agent_id, proactivity, max_wakes_per_day, max_proactive_runs_per_day, \
                  round_every_hours) \
             VALUES ($1, $4, $2, $3, $5) ON CONFLICT (agent_id) DO UPDATE \
             SET proactivity = $4, max_wakes_per_day = $2, max_proactive_runs_per_day = $3, \
                 round_every_hours = $5, updated_at = now()",
        )
        .bind(agent.as_str())
        .bind(limits.wakes)
        .bind(limits.runs)
        .bind(config.mode.as_str())
        .bind(config.round_every_hours)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// How many of `kind` `agent` spent in the day before `now_ms`.
    pub async fn budget_used(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        kind: BudgetKind,
        now_ms: i64,
    ) -> Result<i64, StoreError> {
        let mut tx = self.begin(ctx).await?;
        sqlx::query_scalar(
            "SELECT count(*) FROM agent_budget_use \
             WHERE agent_id = $1 AND kind = $2 AND at_ms > $3",
        )
        .bind(agent.as_str())
        .bind(kind.as_str())
        .bind(now_ms - BUDGET_WINDOW_MS)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query("read what an agent's budget has spent"))
    }

    /// Spends one of `kind` for `reference` (the job or run it is for): a second call with the
    /// same reference spends nothing more.
    pub async fn spend_budget(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        kind: BudgetKind,
        reference: &str,
        now_ms: i64,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "spend an agent's budget";
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "INSERT INTO agent_budget_use (agent_id, kind, ref, at_ms) VALUES ($1, $2, $3, $4) \
             ON CONFLICT DO NOTHING",
        )
        .bind(agent.as_str())
        .bind(kind.as_str())
        .bind(reference)
        .bind(now_ms)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        sqlx::query("DELETE FROM agent_budget_use WHERE agent_id = $1 AND at_ms <= $2")
            .bind(agent.as_str())
            .bind(now_ms - KEEP_WINDOWS * BUDGET_WINDOW_MS)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// When the oldest of `kind` that `agent` spent leaves the day, so room opens again; `None`
    /// when it spent none in it.
    pub async fn budget_frees_at(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        kind: BudgetKind,
        now_ms: i64,
    ) -> Result<Option<i64>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let oldest: Option<i64> = sqlx::query_scalar(
            "SELECT min(at_ms) FROM agent_budget_use \
             WHERE agent_id = $1 AND kind = $2 AND at_ms > $3",
        )
        .bind(agent.as_str())
        .bind(kind.as_str())
        .bind(now_ms - BUDGET_WINDOW_MS)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query("read when an agent's budget frees"))?;
        Ok(oldest.map(|at| at + BUDGET_WINDOW_MS))
    }

    /// Moves events of `agent` that wait to count from `until_ms` instead, so the wake tick
    /// leaves them be until then. They stay in the box, unconsumed.
    pub async fn defer_events(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        ids: &[String],
        until_ms: i64,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "hold events back";
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE agent_inbox SET available_ms = GREATEST(available_ms, $3) \
             WHERE agent_id = $1 AND id = ANY($2) AND consumed_at IS NULL",
        )
        .bind(agent.as_str())
        .bind(ids)
        .bind(until_ms)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }
}
