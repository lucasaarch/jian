//! What Telegram declares to the gateway: an optional bot token and the webhook secret header.

use jian_channel_api::ChannelProvider;
use jian_channel_telegram::{TelegramConfig, TelegramProvider};

#[test]
fn telegram_takes_a_bot_token_and_reads_the_webhook_secret_from_its_header() {
    let provider = TelegramProvider::new(TelegramConfig::default());
    let spec = provider.spec();
    assert_eq!(spec.kind.as_str(), "telegram");
    assert_eq!(
        spec.ingress.secret_header.as_deref(),
        Some("x-telegram-bot-api-secret-token")
    );
    assert_eq!(spec.check_credential(None), Ok(None));
    assert_eq!(spec.check_credential(Some("123:abc")), Ok(Some("123:abc")));
    assert!(spec.check_credential(Some("a b")).is_err());
    assert!(
        spec.help
            .as_deref()
            .is_some_and(|help| help.contains("/start"))
    );
}
