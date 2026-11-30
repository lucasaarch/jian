//! What a tenant's model calls used, in tokens. The caller of a model writes one row per call
//! ([`Database::record_usage_of`]); nothing here calls a model. What a call cost is written with it,
//! at the price of that day: a price that changes later changes nothing that was spent.

use jian_core::{BilledTokens, ModelPrice, ProviderKind};

use crate::machines::iso;
use crate::threads::ThreadId;
use crate::{AgentId, Database, StoreError, TenantCtx};

/// What the calls of a run are counted as: the ones whose prompt is the conversation.
pub const RUN_USAGE: &str = "agent.run";

/// The longest model id or source kept, in characters.
const MAX_TEXT: usize = 200;
/// The most days [`Database::usage_by_day`] looks back.
pub const MAX_USAGE_DAYS: u32 = 366;

/// The tokens of one call. The four counts do not overlap (see `jian_llm::Usage`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TokenCounts {
    /// Prompt tokens neither read from nor written to the cache.
    pub input: u64,
    /// Tokens the model wrote, thinking included.
    pub output: u64,
    /// Prompt tokens read from the cache.
    pub cache_read: u64,
    /// Prompt tokens written to the cache.
    pub cache_write: u64,
}

/// What a call was for and what it is worth, as far as whoever made it knows.
#[derive(Clone, Copy, Debug, Default)]
pub struct UsageOf<'a> {
    /// What the call was for ([`RUN_USAGE`], `thread.compact`...).
    pub source: Option<&'a str>,
    /// The conversation it was made in.
    pub thread: Option<&'a ThreadId>,
    /// The agent it was made for.
    pub agent: Option<&'a AgentId>,
    /// The run that made it.
    pub run: Option<&'a str>,
    /// How many tokens the conversation may hold before it is summarized.
    pub context_limit: Option<u64>,
    /// The model's price; `None` where it is not known, or is not the list price.
    pub price: Option<&'a ModelPrice>,
    /// How many of [`TokenCounts::cache_write`] were written to be kept for an hour, which costs
    /// more.
    pub cache_write_hour: u64,
}

/// How full one agent's conversation is, and what it took in all.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThreadUsage {
    /// The newest call of a run in it, if there was one.
    pub latest: Option<LatestCall>,
    /// How many calls the agent made in it.
    pub calls: i64,
    /// Summed [`TokenCounts::input`].
    pub input: i64,
    /// Summed [`TokenCounts::output`].
    pub output: i64,
    /// Summed [`TokenCounts::cache_read`].
    pub cache_read: i64,
    /// Summed [`TokenCounts::cache_write`].
    pub cache_write: i64,
    /// What the calls with a known price cost, in millionths of a dollar.
    pub cost_microusd: i64,
    /// How many calls have no known price.
    pub unpriced: i64,
}

/// What a run's newest call sent.
#[derive(Clone, Debug, PartialEq, Eq, sqlx::FromRow)]
pub struct LatestCall {
    /// The whole prompt, in tokens.
    pub used: i64,
    /// How much of it was read from the cache.
    pub cached: i64,
    /// What the conversation may hold before it is summarized, if it was said.
    pub context_limit: Option<i64>,
    /// The model id.
    pub model: String,
    /// When, as ISO 8601.
    pub at: String,
}

/// One day's use of one model, in UTC days.
#[derive(Clone, Debug, PartialEq, Eq, sqlx::FromRow)]
pub struct DailyUsage {
    /// `YYYY-MM-DD`.
    pub day: String,
    /// The vendor's name (`anthropic`).
    pub provider: String,
    /// The model id.
    pub model: String,
    /// How many calls.
    pub calls: i64,
    /// Summed [`TokenCounts::input`].
    pub input: i64,
    /// Summed [`TokenCounts::output`].
    pub output: i64,
    /// Summed [`TokenCounts::cache_read`].
    pub cache_read: i64,
    /// Summed [`TokenCounts::cache_write`].
    pub cache_write: i64,
    /// What the calls with a known price cost, in millionths of a dollar.
    pub cost_microusd: i64,
    /// How many calls have no known price.
    pub unpriced: i64,
}

fn clip(text: &str) -> String {
    text.chars().take(MAX_TEXT).collect()
}

/// A count as the database's signed integer; past it, as large as it holds.
fn stored(count: u64) -> i64 {
    i64::try_from(count).unwrap_or(i64::MAX)
}

impl Database {
    /// Writes the use of one call, of which nothing is known but what it was for.
    pub async fn record_usage(
        &self,
        ctx: &TenantCtx,
        provider: ProviderKind,
        model: &str,
        counts: TokenCounts,
        source: Option<&str>,
    ) -> Result<(), StoreError> {
        let of = UsageOf {
            source,
            ..UsageOf::default()
        };
        self.record_usage_of(ctx, provider, model, counts, &of)
            .await
    }

    /// Writes the use of one call.
    pub async fn record_usage_of(
        &self,
        ctx: &TenantCtx,
        provider: ProviderKind,
        model: &str,
        counts: TokenCounts,
        of: &UsageOf<'_>,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "record token usage";
        let cost = of.price.map(|price| {
            price.cost(&BilledTokens {
                input: counts.input,
                output: counts.output,
                cache_read: counts.cache_read,
                cache_write: counts.cache_write,
                cache_write_hour: of.cache_write_hour,
            })
        });
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "INSERT INTO token_usage (provider, model, input_tokens, output_tokens, \
             cache_read_tokens, cache_write_tokens, source, thread_id, agent_id, run_id, \
             context_limit, cost_microusd) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
        )
        .bind(provider.as_str())
        .bind(clip(model))
        .bind(stored(counts.input))
        .bind(stored(counts.output))
        .bind(stored(counts.cache_read))
        .bind(stored(counts.cache_write))
        .bind(of.source.map(clip))
        .bind(of.thread.map(ThreadId::as_str))
        .bind(of.agent.map(AgentId::as_str))
        .bind(of.run)
        .bind(of.context_limit.filter(|limit| *limit > 0).map(stored))
        .bind(cost.map(stored))
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// How full `agent`'s conversation in `thread` is, as its newest call had it, and what the
    /// agent's calls in it took. Subagents' work is in conversations of its own.
    pub async fn thread_usage(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        agent: &AgentId,
    ) -> Result<ThreadUsage, StoreError> {
        const ACTION: &str = "read a conversation's usage";
        let mut tx = self.begin(ctx).await?;
        let latest: Option<LatestCall> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT input_tokens + cache_read_tokens + cache_write_tokens AS used, \
             cache_read_tokens AS cached, context_limit, model, {} AS at FROM token_usage \
             WHERE thread_id = $1 AND agent_id = $2 AND source = $3 ORDER BY id DESC LIMIT 1",
            iso!("at")
        )))
        .bind(thread.as_str())
        .bind(agent.as_str())
        .bind(RUN_USAGE)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let sums: (i64, i64, i64, i64, i64, i64, i64) = sqlx::query_as(
            "SELECT count(*), COALESCE(sum(input_tokens), 0)::bigint, \
             COALESCE(sum(output_tokens), 0)::bigint, COALESCE(sum(cache_read_tokens), 0)::bigint, \
             COALESCE(sum(cache_write_tokens), 0)::bigint, \
             COALESCE(sum(cost_microusd), 0)::bigint, \
             count(*) FILTER (WHERE cost_microusd IS NULL) \
             FROM token_usage WHERE thread_id = $1 AND agent_id = $2",
        )
        .bind(thread.as_str())
        .bind(agent.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let (calls, input, output, cache_read, cache_write, cost_microusd, unpriced) = sums;
        Ok(ThreadUsage {
            latest,
            calls,
            input,
            output,
            cache_read,
            cache_write,
            cost_microusd,
            unpriced,
        })
    }

    /// The tenant's use of the last `days` days (`1..=`[`MAX_USAGE_DAYS`]), by UTC day, vendor
    /// and model, newest day first.
    pub async fn usage_by_day(
        &self,
        ctx: &TenantCtx,
        days: u32,
    ) -> Result<Vec<DailyUsage>, StoreError> {
        let days = i32::try_from(days.clamp(1, MAX_USAGE_DAYS)).unwrap_or(1);
        let mut tx = self.begin(ctx).await?;
        sqlx::query_as(
            "SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, provider, model, \
             count(*)::bigint AS calls, \
             sum(input_tokens)::bigint AS input, sum(output_tokens)::bigint AS output, \
             sum(cache_read_tokens)::bigint AS cache_read, \
             sum(cache_write_tokens)::bigint AS cache_write, \
             COALESCE(sum(cost_microusd), 0)::bigint AS cost_microusd, \
             count(*) FILTER (WHERE cost_microusd IS NULL) AS unpriced \
             FROM token_usage WHERE at >= now() - make_interval(days => $1) \
             GROUP BY 1, provider, model ORDER BY 1 DESC, provider, model",
        )
        .bind(days)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read token usage"))
    }
}
