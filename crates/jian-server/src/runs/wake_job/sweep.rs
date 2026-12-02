//! The sweeps that queue a wake for every agent whose events have settled.

use jian_store::{Database, NewJob, StoreError, TenantCtx};
use serde_json::json;

use super::{AGENT_WAKE_KIND, SETTLE_MS};
/// Queues a wake for every agent of every tenant whose events have settled at `now_ms`. Returns
/// how many jobs this call created. The key names the agent and its oldest waiting event, so any
/// number of ticks queue it once while it waits or runs.
pub async fn tick(db: &Database, now_ms: i64) -> Result<usize, StoreError> {
    let mut queued = 0;
    for id in db.list_tenants().await? {
        let ctx: TenantCtx = db.tenant(id).await?;
        for (agent, seq) in db.agents_to_wake(&ctx, now_ms, SETTLE_MS).await? {
            let job = NewJob::new(AGENT_WAKE_KIND, json!({ "agentId": agent.as_str() }))
                .idempotent(format!("wake:{}:{seq}", agent.as_str()));
            if db.enqueue_job(&ctx, job).await?.created {
                queued += 1;
            }
        }
    }
    Ok(queued)
}

/// Writes the round of every agent of every tenant whose interval has passed at `now_ms`. Returns
/// how many it wrote. A round is an event like the others, so the next [`tick`] queues the wake
/// that handles it once it has settled; calling this again in the same window writes nothing.
pub async fn round_tick(db: &Database, now_ms: i64) -> Result<usize, StoreError> {
    let mut written = 0;
    for id in db.list_tenants().await? {
        let ctx: TenantCtx = db.tenant(id).await?;
        written += db.queue_due_rounds(&ctx, now_ms).await?;
    }
    Ok(written)
}
