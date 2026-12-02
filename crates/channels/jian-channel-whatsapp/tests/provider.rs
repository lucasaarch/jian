//! What `WhatsApp` declares to the gateway: it is paired, so it takes no credential.

use jian_channel_api::ChannelProvider;
use jian_channel_whatsapp::WhatsappProvider;

#[test]
fn whatsapp_is_paired_and_takes_no_credential() {
    let provider = WhatsappProvider::new();
    let spec = provider.spec();
    assert_eq!(spec.kind.as_str(), "whatsapp");
    assert!(spec.credential.is_none());
    assert!(spec.check_credential(Some("token")).is_err());
    assert!(!spec.multi_account);
    assert!(provider.connect().is_none() && provider.webhook().is_none());
}
