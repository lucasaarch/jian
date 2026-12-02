//! The chat channels this build carries, built here because only a binary may name both the
//! gateway and the channels. The server is given the registry and knows none of them.

use std::sync::Arc;

use jian_channel_api::ChannelRegistry;

/// Every channel of this build. `slack` is the Slack app of this gateway, when one is set up:
/// without it the channel is registered but inert (it answers "not configured").
///
/// Slack keeps its credentials in the environment until the relay takes them over.
#[must_use]
pub fn registry(slack: Option<jian_channel_slack::SlackConfig>) -> ChannelRegistry {
    ChannelRegistry::new()
        .with(Arc::new(jian_channel_whatsapp::WhatsappProvider::new()))
        .with(Arc::new(jian_channel_telegram::TelegramProvider::new(
            jian_channel_telegram::TelegramConfig::default(),
        )))
        .with(Arc::new(jian_channel_discord::DiscordProvider::new(
            jian_channel_discord::DiscordConfig::default(),
        )))
        .with(Arc::new(jian_channel_slack::SlackProvider::new(slack)))
}
