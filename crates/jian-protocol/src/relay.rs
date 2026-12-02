//! The contract between a gateway and the Jian OAuth relay.
//!
//! The relay is a separate service that holds Jian's own app secrets. A gateway never holds one:
//! it asks the relay to run the OAuth code exchange and the token refresh, to mint short-lived
//! tokens, and to deliver the webhooks of the services it is bound to. Both sides build on the
//! types here, so a change that a peer of the other version would misread bumps
//! [`link::LINK_PROTOCOL_VERSION`].
//!
//! The contract is generic. A provider is an opaque string: the id of the plugin or channel the
//! relay keys its app configuration by, and it appears in the URL path of the HTTPS calls and in
//! each [`link::RelayEvent`]. An external id (what the service calls the thing a binding is about)
//! is an opaque string too. A provider that needs more than that to describe a binding or a
//! sign-in carries it in an opaque JSON `data` or `params` field that only its own plugin reads.
//!
//! # Calls
//!
//! The request and response calls are HTTPS with JSON bodies; the paths come from
//! [`connect_start_path`], [`connect_exchange_path`], [`connect_unbind_path`],
//! [`token_refresh_path`] and [`access_token_path`]. A refused call answers a non-2xx status with
//! a [`RelayRefusal`] body. The caller is the relay key (the `Authorization: Bearer` header),
//! which also names the gateway deployment a binding belongs to.
//!
//! 1. [`connect::ConnectStartBody`] starts a sign-in and answers where to send the browser.
//! 2. The browser comes back to `return_to?handle=...` with a one-time handle, valid for at most
//!    two minutes.
//! 3. [`connect::ConnectExchangeBody`] swaps the handle and the PKCE verifier for
//!    [`connect::Exchanged`], and records the binding of the external id to (key, tenant). The
//!    relay binds an external id only when the person proved access to it during the sign-in.
//! 4. [`token::RefreshBody`] swaps a refresh token for a new [`token::TokenPair`]; the caller
//!    persists the rotated pair.
//! 5. [`token::AccessTokenBody`] asks for a short-lived access token for a bound external id.
//! 6. [`connect::UnbindBody`] removes the binding.
//!
//! # Delivery
//!
//! Webhooks arrive at the relay, which verifies them and delivers each over the gateway's
//! outbound WebSocket at [`link::LINK_PATH`] (see [`link`] for the framing).
//!
//! - **At least once.** An event is delivered until it is acked; a gateway must treat a repeat
//!   as normal and stay idempotent (by the provider's own delivery id as the backstop).
//! - **Ack by relay event id.** [`link::RelayEvent::id`] is the relay's; the gateway answers
//!   [`link::LinkKind::Ack`] with it after it has durably queued the work.
//! - **60 s requeue.** An event not acked within 60 seconds goes back to the queue and may be
//!   sent on any socket of the same key, also after a reconnect.
//! - **24 h retention.** The relay keeps an unacked event for 24 hours, then drops it.
//! - **One copy per bound tenant.** An external id may be bound to several tenants. Each of
//!   them gets its own copy of the event, with its own `id` and its own `tenant`, and a gateway
//!   drops an event whose tenant is not one of its own.
//! - **One socket per event.** The relay sends a copy to exactly one connected socket of the key.
//!
//! Every type derives `ts_rs::TS`, and `make protocol-gen` writes them to `packages/protocol`.
//! The JSON field names are camelCase, as everywhere in this crate; enum values and frame `type`
//! tags are `snake_case`.

pub mod connect;
pub mod link;
pub mod token;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Where the gateway starts a sign-in, under the relay's base URL.
pub fn connect_start_path(provider: &str) -> String {
    format!("/v1/connect/{provider}/start")
}

/// Where the gateway swaps a handle for the tokens and the external id.
pub fn connect_exchange_path(provider: &str) -> String {
    format!("/v1/connect/{provider}/exchange")
}

/// Where the gateway removes a binding.
pub fn connect_unbind_path(provider: &str) -> String {
    format!("/v1/connect/{provider}/unbind")
}

/// Where the gateway swaps a refresh token for a new pair.
pub fn token_refresh_path(provider: &str) -> String {
    format!("/v1/token/{provider}/refresh")
}

/// Where the gateway asks for a short-lived access token for a bound external id.
pub fn access_token_path(provider: &str) -> String {
    format!("/v1/token/{provider}/access")
}

/// Why the relay refused a call. The status code is the HTTP layer's; this says what to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "snake_case")]
pub enum RefusalCode {
    /// `return_to` is not under the origin registered for the relay key.
    InvalidReturnTo,
    /// The handle is unknown, already used, or older than its two minutes.
    HandleExpired,
    /// The external id is not bound to this key and tenant.
    NotBound,
    /// The provider says the refresh token is no longer valid: the account needs a new sign-in.
    RefreshInvalid,
    /// The person did not prove access to the external id during the sign-in, so it is not bound.
    AccessNotProven,
    /// The relay has no app configured for this provider.
    UnknownProvider,
}

/// The body of every refused call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
pub struct RelayRefusal {
    /// What went wrong, for the caller to act on.
    pub code: RefusalCode,
    /// The reason, for a person to read.
    pub message: String,
}
