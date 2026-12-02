//! Who a token is, and how the gateway's plain HTTP routes refuse: the JSON of `GET /v1/me` and
//! of every error body.
//!
//! The gateway knows homes and their tokens, not people. A self-hosted install is opened with its
//! owner token (`JIAN_API_TOKEN`); a Cloud home with a session token that the control plane asks
//! the store for. Nobody signs in to the gateway itself.
//!
//! The wire is JSON in camelCase, and a refusal is [`ErrorBody`] with a status that says the
//! class of failure.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// `GET /v1/me`: the home the token opens, and what kind of token it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct Me {
    /// The home (tenant) the token belongs to.
    pub tenant: String,
    /// `owner`, `session`, `machine` or `device`. The owner token and a session both act as the
    /// home's owner.
    pub kind: String,
    /// The machine or phone the token acts as; `null` for the owner token and a session.
    pub subject: Option<String>,
}

/// The body of every refusal of these routes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ErrorBody {
    /// A short code that does not change: `unauthorized`, `forbidden`, `not_found`, ...
    pub error: String,
    /// A sentence for a person.
    pub message: String,
}
