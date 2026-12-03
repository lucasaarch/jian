//! The gateway as a client of the Jian relay (`jian_protocol::relay`): the HTTPS calls its plugins
//! make through [`RelayClient`], and the one outbound link ([`run_link`]) the relay delivers the
//! webhooks it verified over.
//!
//! The relay is optional and both editions carry it. Without a [`RelayConfig`] the gateway boots
//! as before: no link is opened, and a plugin's relay call fails closed with "relay not
//! configured". An event that comes over the link is queued as a job in the tenant it names before
//! it is acked, so a gateway that dies in between gets it again; the queue's idempotency keys make
//! the repeat queue nothing new.

mod client;
mod ingress;
mod link;

pub use client::{RelayClient, RelayConfig, RelayError};
pub use link::{LinkEnd, run_link};
