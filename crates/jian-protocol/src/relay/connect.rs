//! Signing in to a provider and binding an external id to a tenant.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::token::TokenPair;

/// `POST /v1/connect/{provider}/start`: begin a sign-in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectStartBody {
    /// The tenant the sign-in is for. The relay binds the result to it.
    pub tenant: String,
    /// The gateway's own id for the account being connected, bound into the signed state.
    pub account_ref: String,
    /// The PKCE challenge; the gateway keeps the verifier.
    pub code_challenge: String,
    /// Where the browser returns, with `?handle=...` added. It must sit under the origin
    /// registered for the relay key.
    pub return_to: String,
    /// What the provider's plugin asked for beyond the common call, such as scopes. Opaque here.
    #[serde(default)]
    #[ts(type = "unknown", optional)]
    pub params: Option<serde_json::Value>,
}

/// The answer to [`ConnectStartBody`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectStartAnswer {
    /// Where to send the browser, carrying a relay-signed state.
    pub authorize_url: String,
}

/// `POST /v1/connect/{provider}/exchange`: finish a sign-in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ConnectExchangeBody {
    /// The one-time handle the browser brought back in `return_to`.
    pub handle: String,
    /// The PKCE verifier whose challenge started the sign-in.
    pub code_verifier: String,
}

/// What a finished sign-in bound.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct Exchanged {
    /// The tokens, for a provider whose calls the gateway makes itself. `None` for one whose
    /// tokens the relay mints on request ([`super::token::AccessTokenBody`]).
    pub tokens: Option<TokenPair>,
    /// What was bound.
    pub external: External,
}

/// The external thing a binding is about, as the provider names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct External {
    /// The id the relay matches a webhook to, and the gateway passes back to unbind or to ask
    /// for a token.
    pub id: String,
    /// A name for a person to read, when the provider has one.
    pub label: Option<String>,
    /// Whatever else its plugin needs to keep about the binding. Opaque here.
    #[ts(type = "unknown")]
    pub data: serde_json::Value,
}

/// `POST /v1/connect/{provider}/unbind`: remove a binding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct UnbindBody {
    /// The tenant the binding is for. An external id may be bound to several.
    pub tenant: String,
    /// [`External::id`].
    pub external_id: String,
}
