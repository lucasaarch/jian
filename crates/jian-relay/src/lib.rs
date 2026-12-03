//! The Jian OAuth relay: a service that holds Jian's own app secrets so a gateway never has to.
//!
//! It runs the OAuth code exchange and the token refresh for gateways, mints short-lived access
//! tokens, and receives provider webhooks and delivers them to gateways over their outbound
//! `/v1/link` WebSocket. The wire contract is `jian_protocol::relay`; [`router`] serves it.
//!
//! This crate knows no provider. What is specific to one service (its authorize URL, its token
//! endpoint, how its webhooks are signed) is behind the [`Provider`] trait, and the binary
//! registers the implementations in [`Providers`]. It also keeps no token: the store holds relay
//! keys (as hashes), bindings (external ids), for two minutes at most the one-time handles of a
//! sign-in (as hashes), and the outbox of verified webhooks waiting for their gateway's ack (24
//! hours at most), in the `relay` schema of its own database.
//!
//! It does not read the environment (the binary builds [`RelayConfig`]) and does not touch the
//! gateway's `platform` or tenant schemas.

mod clock;
mod config;
mod connect;
mod error;
mod http;
mod ids;
mod link;
mod provider;
mod store;
mod token;
mod webhook;

pub use clock::Clock;
pub use config::{Providers, RelayConfig};
pub use error::RelayError;
pub use http::{RelayState, router};
pub use ids::{BindingId, KeyId};
/// The secret type of [`ProviderApp::secrets`] and [`Provider::refresh`], so a provider crate
/// needs no other dependency to read or build one.
pub use jian_store::secrets::Secret;
pub use provider::{
    BoxFuture, Challenge, Delivery, Exchange, ExchangeRequest, Provider, ProviderApp, ProviderCtx,
    StartRequest, Webhook, WebhookOutcome,
};
pub use store::{Binding, RelayStore};
