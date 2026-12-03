//! The `WhatsApp` backend keeps its session in the gateway's vault, through the store the hub
//! hands each account, across a restart, and forgets it when the account is logged out.

use std::sync::{Arc, Mutex};

use jian_channel_api::fake::{FakeChannel, FakeProvider};
use jian_channel_api::{
    Backoff, Channel, ChannelKind, ChannelRegistry, ChannelSpec, Disconnect, PairingMethod,
    SessionStore,
};
use jian_channel_whatsapp::SessionBackend;
use jian_server::{ChannelHub, Settings};
use jian_store::AgentId;
use tokio_util::sync::CancellationToken;
use whatsapp_rust::wacore::store::traits::{DeviceStore as _, SignalStore as _};

use super::support::Gateway;

#[tokio::test]
async fn the_whatsapp_backend_keeps_its_session_in_the_database_across_a_restart_and_forgets_it() {
    let gateway = Gateway::start(ChannelRegistry::new(), Settings::default()).await;
    let side = &gateway.tenants.a;
    let agent = AgentId::new(gateway.agent(&side.session, "pear").await);
    let account = gateway
        .db
        .create_channel_account(
            &side.ctx,
            &agent,
            "whatsapp",
            Some("5511900000001@chat.test"),
        )
        .await
        .unwrap();

    // The store the hub hands an account's channel, as the real provider would be handed it.
    let kept: Arc<Mutex<Option<Arc<dyn SessionStore>>>> = Arc::default();
    let into = kept.clone();
    let fake = FakeChannel::new(ChannelKind::new("whatsapp"));
    let hub = ChannelHub::new(
        gateway.db.clone(),
        gateway.state.slots.clone(),
        CancellationToken::new(),
        Backoff::DEFAULT,
        ChannelRegistry::new().with(Arc::new(FakeProvider::new(
            ChannelSpec::new(ChannelKind::new("whatsapp")),
            move |store| {
                *into.lock().unwrap() = Some(store);
                Arc::new(fake.clone()) as Arc<dyn Channel>
            },
        ))),
    );
    hub.connect(&side.ctx, &account, PairingMethod::Resume)
        .unwrap();
    let store = kept
        .lock()
        .unwrap()
        .clone()
        .expect("the opener got a store");

    let first = SessionBackend::new(store.clone());
    first.create().await.unwrap();
    first
        .put_session("a@s.whatsapp.net", b"ratchet")
        .await
        .unwrap();
    // A restart builds a new backend over the same account's store.
    let second = SessionBackend::new(store.clone());
    assert!(second.exists().await.unwrap());
    assert_eq!(
        second
            .get_session("a@s.whatsapp.net")
            .await
            .unwrap()
            .as_deref(),
        Some(&b"ratchet"[..])
    );
    // The other tenant has no such account, so its rows hold nothing of it.
    let rows = gateway
        .db
        .channel_session_keys(&gateway.tenants.b.ctx, &account.id, "")
        .await
        .unwrap();
    assert_eq!(rows, Vec::<String>::new());

    hub.disconnect(&side.ctx, &account, Disconnect::LogOut)
        .await
        .unwrap();
    assert!(!second.exists().await.unwrap());
    hub.shutdown().await;
    gateway.stop().await;
}
