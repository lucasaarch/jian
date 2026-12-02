//! What a workspace may use and what it has used: the bodies of `GET /v1/usage`,
//! `GET /v1/usage/daily` and `GET /v1/threads/{id}/context`.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// `GET /v1/usage`: the owner's view of the limits the workspace is held to and where it stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct UsageView {
    /// The most runs at the same time; `null` for no limit.
    pub max_concurrent_runs: Option<u32>,
    /// The most tokens in a UTC calendar month; `null` for no limit.
    pub monthly_token_limit: Option<u64>,
    /// The most bytes of data; `null` for no limit.
    pub disk_limit_bytes: Option<u64>,
    /// The most minutes of machine time in a UTC calendar month; `null` for no limit.
    pub machine_minute_limit: Option<u64>,
    /// Runs holding a place now.
    pub concurrent_runs: u32,
    /// Tokens used this UTC month: input, output and both cache kinds.
    pub monthly_tokens: u64,
    /// Whole minutes of machine time the runs held this UTC month.
    pub machine_minutes: u64,
    /// Bytes the workspace's data takes: tables, indexes and large values.
    pub disk_bytes: u64,
}

/// What some calls of a model used. Prompt tokens are in exactly one of the three prompt counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct UsageTotals {
    /// How many calls.
    #[ts(type = "number")]
    pub calls: u64,
    /// Prompt tokens neither read from the cache nor written to it.
    #[ts(type = "number")]
    pub input: u64,
    /// Tokens written, thinking included.
    #[ts(type = "number")]
    pub output: u64,
    /// Prompt tokens read from the cache.
    #[ts(type = "number")]
    pub cache_read: u64,
    /// Prompt tokens written to the cache.
    #[ts(type = "number")]
    pub cache_write: u64,
    /// What the calls cost at the vendor's list price, in millionths of a dollar. A subscription is
    /// not billed by it.
    #[ts(type = "number")]
    pub cost_microusd: u64,
    /// How many of the calls are not in the cost, as no price is known for them.
    #[ts(type = "number")]
    pub unpriced_calls: u64,
}

/// One day's use of one model, in UTC days.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct UsageDay {
    /// `YYYY-MM-DD`.
    pub day: String,
    /// The vendor (`anthropic`).
    pub provider: String,
    /// The model id.
    pub model: String,
    /// What its calls used.
    #[serde(flatten)]
    pub totals: UsageTotals,
}

/// `GET /v1/usage/daily`: the owner's view of what the workspace's calls used, by day and model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct UsageDays {
    /// The days, newest first.
    pub items: Vec<UsageDay>,
}

/// How full a conversation is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ContextFill {
    /// The tokens the newest call sent.
    #[ts(type = "number")]
    pub used: u64,
    /// How many of them were read from the cache.
    #[ts(type = "number")]
    pub cached: u64,
    /// How many the conversation may hold before it is summarized; `null` where it was not said.
    #[ts(type = "number | null")]
    pub limit: Option<u64>,
    /// The model that was called.
    pub model: String,
    /// When, UTC ISO 8601.
    pub at: String,
}

/// `GET /v1/threads/{id}/context`: how full an agent's conversation is and what it took.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ThreadContext {
    /// As of the newest call; `null` before the first.
    pub latest: Option<ContextFill>,
    /// What the agent's calls in it used.
    pub totals: UsageTotals,
}
