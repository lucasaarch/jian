//! The public gateway readiness response and the capabilities of its edition.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Whether this gateway offers server capabilities such as channels and connected machines. In
/// either mode a home has one owner, and a token (not a person) opens it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "snake_case")]
pub enum GatewayMode {
    /// The gateway the Jian desktop app hosts: no channels, machines or public links.
    Local,
    /// A self-hosted or Cloud gateway, with server capabilities.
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
