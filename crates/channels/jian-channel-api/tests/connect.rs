//! The generic doors a channel may open: connect, webhook and the registry that holds them.

use std::sync::Arc;

use jian_channel_api::fake::{FakeChannel, FakeProvider};
use jian_channel_api::{
    ChannelInstall, ChannelKind, ChannelProvider, ChannelRegistry, ChannelSpec, WebhookRequest,
};
use zeroize::Zeroizing;

fn provider(name: &str) -> Arc<dyn ChannelProvider> {
    let kind = ChannelKind::new(name);
    Arc::new(FakeProvider::sharing(
        ChannelSpec::new(kind.clone()),
        FakeChannel::new(kind),
    ))
}

#[test]
fn a_channel_without_connect_answers_unsupported() {
    let provider = provider("some_chat");
    assert!(provider.connect().is_none());
    assert!(provider.webhook().is_none());
}

#[test]
fn the_registry_finds_a_channel_by_name_and_keeps_two_apart() {
    let registry = ChannelRegistry::new()
        .with(provider("some_chat"))
        .with(provider("other_chat"));
    assert_eq!(registry.names(), ["other_chat", "some_chat"]);
    assert!(registry.get("some_chat").is_some());
    assert!(registry.get("missing").is_none());
}

#[test]
fn a_name_that_cannot_be_stored_is_not_registered() {
    let registry = ChannelRegistry::new().with(provider("Bad Name"));
    assert_eq!(registry.names(), Vec::<&str>::new());
}

#[test]
fn an_install_does_not_print_its_session() {
    let install = ChannelInstall {
        address: "ws-1".to_owned(),
        session: vec![(
            "token".to_owned(),
            Zeroizing::new(b"synthetic-secret".to_vec()),
        )],
    };
    let printed = format!("{install:?}");
    assert!(printed.contains("ws-1") && !printed.contains("synthetic-secret"));
}

#[test]
fn a_webhook_request_reads_its_declared_headers() {
    let request = WebhookRequest {
        headers: vec![("x-signature".to_owned(), "v0=abc".to_owned())],
        body: Vec::new(),
    };
    assert_eq!(request.header("x-signature"), Some("v0=abc"));
    assert_eq!(request.header("x-other"), None);
}
