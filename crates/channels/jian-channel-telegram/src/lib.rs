//! The Telegram provider: a [`jian_channel_api::Channel`] over the Bot API, for one bot.
//!
//! No Telegram type crosses the contract. The HTTP is a small client of this crate on the
//! workspace's one `reqwest` (rustls with ring): the Bot API is plain JSON, and a bot library
//! would bring its own HTTP stack and TLS. The bot's token lives only in the
//! [`SessionStore`] the gateway gives the account (its vault), and in the URLs of the requests;
//! it is in no log line, error text or `Debug`, and the URL of a file download, which holds it
//! too, never leaves [`TelegramChannel`].
//!
//! Updates come by `getUpdates`, or by a webhook when the gateway has a public address (see
//! [`jian_channel_api::Channel::use_push`]). A bot cannot write to someone
//! who never messaged it: that is reported as
//! [`ChannelError::InvalidTarget`](jian_channel_api::ChannelError::InvalidTarget) with a message
//! that says so.
//!
//! This crate does not decide who may talk to the agent, keep the inbox, or reconnect after a
//! logout: the gateway does.

mod bot;
mod channel;
mod outbound;
mod wire;

use std::sync::Arc;
use std::time::Duration;

use jian_channel_api::{
    Backoff, Channel, ChannelKind, ChannelProvider, ChannelSpec, CredentialSpec, IngressSpec,
    SessionStore,
};

pub use channel::TelegramChannel;

/// How a channel reaches Telegram. The binary builds it; the default is the real service.
#[derive(Clone, Debug)]
pub struct TelegramConfig {
    /// The Bot API's address, without a trailing slash. A test points it at a local fake.
    pub api_base: String,
    /// How long one `getUpdates` waits for news, in whole seconds of the request.
    pub poll_timeout: Duration,
    /// The wait before asking again after a failure.
    pub backoff: Backoff,
}

impl Default for TelegramConfig {
    fn default() -> Self {
        Self {
            api_base: "https://api.telegram.org".to_owned(),
            poll_timeout: Duration::from_secs(30),
            backoff: Backoff::DEFAULT,
        }
    }
}

/// A Telegram channel keeping its token and offset in `store`: what the hub's opener returns.
#[must_use]
pub fn open(store: Arc<dyn SessionStore>, config: TelegramConfig) -> Arc<dyn Channel> {
    Arc::new(TelegramChannel::new(store, config))
}

/// The name Telegram is registered under.
pub const KIND: &str = "telegram";

/// The header Telegram puts the webhook's secret in.
const SECRET_HEADER: &str = "x-telegram-bot-api-secret-token";

/// Telegram as a registrable channel: accounts take a bot token and are told of pushes through
/// the secret header.
pub struct TelegramProvider {
    spec: ChannelSpec,
    config: TelegramConfig,
}

impl TelegramProvider {
    /// The provider for bots reached through `config`.
    #[must_use]
    pub fn new(config: TelegramConfig) -> Self {
        let mut spec = ChannelSpec::new(ChannelKind::new(KIND));
        spec.credential = Some(CredentialSpec {
            label: "bot token".to_owned(),
            required: false,
        });
        spec.ingress = IngressSpec {
            secret_header: Some(SECRET_HEADER.to_owned()),
            webhook_headers: Vec::new(),
        };
        spec.help = Some(
            "A bot can only write to someone who already sent it /start, so that person has to \
             start the bot first."
                .to_owned(),
        );
        Self { spec, config }
    }
}

impl ChannelProvider for TelegramProvider {
    fn spec(&self) -> &ChannelSpec {
        &self.spec
    }

    fn open(&self, store: Arc<dyn SessionStore>) -> Option<Arc<dyn Channel>> {
        Some(open(store, self.config.clone()))
    }
}
