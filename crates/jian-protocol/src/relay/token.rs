//! Tokens: refresh and short-lived minting.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// An access token with what renews it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct TokenPair {
    /// The bearer for the provider's API.
    pub access_token: String,
    /// What renews it, when the provider issues one. A provider may rotate it on every refresh.
    pub refresh_token: Option<String>,
    /// When the access token stops working, in Unix seconds, when the provider says.
    #[ts(type = "number | null")]
    pub expires_at: Option<i64>,
}

/// `POST /v1/token/{provider}/refresh`; the answer is a [`TokenPair`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct RefreshBody {
    /// The refresh token to swap.
    pub refresh_token: String,
}

/// `POST /v1/token/{provider}/access`: a short-lived access token for a bound external id.
/// The relay refuses one not bound to this key and tenant; the answer is a [`AccessToken`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AccessTokenBody {
    /// The tenant the binding is for.
    pub tenant: String,
    /// [`super::connect::External::id`].
    pub external_id: String,
}

/// A short-lived access token for a bound external id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AccessToken {
    /// The bearer for the provider's API.
    pub token: String,
    /// When it stops working, in Unix seconds. The caller renews before then.
    #[ts(type = "number")]
    pub expires_at: i64,
}
