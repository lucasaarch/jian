//! The real server with the real channels, composed as `bins/jian-server` composes them: what the
//! server tests prove with fakes, proved again against each channel's own declarations. Slack's
//! install and events, the credential each channel takes and the header Telegram's webhook
//! secret travels in, and the `WhatsApp` session's trip through the gateway's vault.
#![cfg(all(feature = "channels", feature = "channel-webhooks"))]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod accounts;
mod removed_routes;
mod slack;
mod support;
mod whatsapp_session;
