//! Tokens: refresh and short-lived minting.

use std::fmt;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::REDACTED;

/// An access token with what renews it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct TokenPair {
    /// The bearer for the provider's API.
    pub access_token: String,
    /// What renews it, when the provider issues one. A provider may rotate it on every refresh.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub refresh_token: Option<String>,
    /// When the access token stops working, in Unix seconds, when the provider says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(type = "number", optional)]
    pub expires_at: Option<i64>,
}

impl fmt::Debug for TokenPair {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TokenPair")
            .field("access_token", &format_args!("{REDACTED}"))
            .field(
                "refresh_token",
                &self.refresh_token.as_ref().map(|_| REDACTED),
            )
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

/// `POST /v1/token/{provider}/refresh`; the answer is a [`TokenPair`]. The relay checks that the
/// refresh token belongs to the caller's key and to a binding of it, and refuses any other with
/// [`super::RefusalCode::RefreshInvalid`].
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct RefreshBody {
    /// The refresh token to swap.
    pub refresh_token: String,
}

impl fmt::Debug for RefreshBody {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RefreshBody")
            .field("refresh_token", &format_args!("{REDACTED}"))
            .finish()
    }
}

/// `POST /v1/token/{provider}/access`: a short-lived access token for a bound external id.
/// The relay refuses one not bound to this key and tenant; the answer is an [`AccessToken`].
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
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AccessToken {
    /// The bearer for the provider's API.
    pub token: String,
    /// When it stops working, in Unix seconds. The caller renews before then.
    #[ts(type = "number")]
    pub expires_at: i64,
}

impl fmt::Debug for AccessToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AccessToken")
            .field("token", &format_args!("{REDACTED}"))
            .field("expires_at", &self.expires_at)
            .finish()
    }
}
