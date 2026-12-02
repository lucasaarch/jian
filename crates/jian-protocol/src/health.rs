//! The public gateway readiness response and the capabilities of its edition.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Whether this gateway offers server capabilities such as channels and connected machines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "snake_case")]
pub enum GatewayMode {
    /// A single-owner gateway hosted by the Jian desktop app.
    Local,
    /// A self-hosted or cloud gateway with server capabilities.
    Server,
}

/// The public readiness response shared by the startup screen and gateway setup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct GatewayHealth {
    /// `ok` or `unavailable`.
    pub status: String,
    /// `up` or `down`.
    pub database: String,
    /// The capability profile of this gateway.
    pub mode: GatewayMode,
}
