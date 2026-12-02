//! What Discord declares to the gateway: an account is its bot token, and a token is required.

use jian_channel_api::ChannelProvider;
use jian_channel_discord::{DiscordConfig, DiscordProvider};

#[test]
fn a_discord_account_needs_its_bot_token_as_one_word() {
    let provider = DiscordProvider::new(DiscordConfig::default());
    let spec = provider.spec();
    assert_eq!(spec.kind.as_str(), "discord");
    assert!(spec.check_credential(None).is_err());
    assert!(spec.check_credential(Some("   ")).is_err());
    assert!(spec.check_credential(Some("two words")).is_err());
    assert!(spec.check_credential(Some(&"x".repeat(513))).is_err());
    assert_eq!(spec.check_credential(Some(" token ")), Ok(Some("token")));
    assert!(!spec.multi_account);
}
