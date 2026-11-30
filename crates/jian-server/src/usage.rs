//! What was used: `GET /v1/usage`, the workspace's limits and what it has used of them;
//! `GET /v1/usage/daily`, its calls by day and model; and `GET /v1/threads/{id}/context`, one
//! agent's conversation.

use axum::Json;
use axum::extract::{Path, Query, State};
use jian_protocol::quotas::{
    ContextFill, ThreadContext, UsageDay, UsageDays, UsageTotals, UsageView,
};
use serde::Deserialize;

use crate::AppState;
use crate::auth::Principal;
use crate::http::{Refusal, require_admin, tenant_ctx};
use crate::memories::{seen_agent, seen_thread};
use crate::workspace::{failure, now_ms, viewer};

/// How many days are shown when none are asked for.
const DEFAULT_DAYS: u32 = 30;

/// A stored count, which is never negative.
fn count(stored: i64) -> u64 {
    u64::try_from(stored).unwrap_or(0)
}

#[derive(Debug, Deserialize)]
pub(crate) struct DailyQuery {
    days: Option<u32>,
}

/// `GET /v1/usage/daily?days=`: an admin.
pub(crate) async fn daily(
    State(app): State<AppState>,
    principal: Principal,
    Query(query): Query<DailyQuery>,
) -> Result<Json<UsageDays>, Refusal> {
    require_admin(&principal, "see the workspace's usage")?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let days = app
        .db
        .usage_by_day(&ctx, query.days.unwrap_or(DEFAULT_DAYS))
        .await
        .map_err(|e| failure(&e))?;
    let items = days
        .into_iter()
        .map(|day| UsageDay {
            day: day.day,
            provider: day.provider,
            model: day.model,
            totals: UsageTotals {
                calls: count(day.calls),
                input: count(day.input),
                output: count(day.output),
                cache_read: count(day.cache_read),
                cache_write: count(day.cache_write),
                cost_microusd: count(day.cost_microusd),
                unpriced_calls: count(day.unpriced),
            },
        })
        .collect();
    Ok(Json(UsageDays { items }))
}

#[derive(Debug, Deserialize)]
pub(crate) struct ContextQuery {
    agent: String,
}

/// `GET /v1/threads/{id}/context?agent=`: whoever sees the thread and the agent.
pub(crate) async fn context(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<ContextQuery>,
) -> Result<Json<ThreadContext>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread = seen_thread(&app, &ctx, &viewer, id).await?;
    let agent = seen_agent(&app, &ctx, &viewer, query.agent).await?;
    let usage = app
        .db
        .thread_usage(&ctx, &thread, &agent)
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(ThreadContext {
        latest: usage.latest.map(|call| ContextFill {
            used: count(call.used),
            cached: count(call.cached),
            limit: call.context_limit.map(count),
            model: call.model,
            at: call.at,
        }),
        totals: UsageTotals {
            calls: count(usage.calls),
            input: count(usage.input),
            output: count(usage.output),
            cache_read: count(usage.cache_read),
            cache_write: count(usage.cache_write),
            cost_microusd: count(usage.cost_microusd),
            unpriced_calls: count(usage.unpriced),
        },
    }))
}

/// `GET /v1/usage`: an admin.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
) -> Result<Json<UsageView>, Refusal> {
    require_admin(&principal, "see the workspace's usage")?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let limits = app.db.quotas(&ctx).await.map_err(|e| failure(&e))?;
    let used = app
        .db
        .quota_usage(&ctx, now_ms())
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(UsageView {
        max_concurrent_runs: limits.max_concurrent_runs,
        monthly_token_limit: limits.monthly_tokens,
        disk_limit_bytes: limits.disk_bytes,
        machine_minute_limit: limits.machine_minutes,
        concurrent_runs: used.concurrent_runs,
        monthly_tokens: used.monthly_tokens,
        machine_minutes: used.machine_minutes,
        disk_bytes: used.disk_bytes,
    }))
}
