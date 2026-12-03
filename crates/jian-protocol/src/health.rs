//! The public gateway readiness response.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The public readiness response shared by the startup screen and gateway setup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct GatewayHealth {
    /// `ok` or `unavailable`.
    pub status: String,
    /// `up` or `down`.
    pub database: String,
}
