//! The Jian OAuth relay: a service that holds Jian's own app secrets so a gateway never has to.
//!
//! It runs the OAuth code exchange and the token refresh for gateways, mints short-lived access
//! tokens, and receives provider webhooks and delivers them to gateways over their outbound
//! `/v1/link` WebSocket. The wire contract is `jian_protocol::relay`.
//!
//! This crate knows no provider. What is specific to one service (its authorize URL, its token
//! endpoint, how its webhooks are signed) is behind the [`Provider`] trait, and the binary
//! registers the implementations in [`Providers`]. It also keeps no token: the store holds relay
//! keys (as hashes) and bindings (external ids), in the `relay` schema of its own database.
//!
//! It does not read the environment (the binary builds [`RelayConfig`]) and does not touch the
//! gateway's `platform` or tenant schemas.

mod config;
mod error;
mod ids;
mod provider;
mod store;

pub use config::{Providers, RelayConfig};
pub use error::RelayError;
pub use ids::{BindingId, KeyId};
pub use provider::{
    BoxFuture, Challenge, Delivery, Exchange, ExchangeRequest, Provider, ProviderApp, ProviderCtx,
    StartRequest, Webhook, WebhookOutcome,
};
pub use store::{Binding, RelayStore};
