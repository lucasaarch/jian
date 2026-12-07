//! The gateway's link to the relay, against the real relay: its router on a local listener, its
//! schema in a test database of its own, a provider that exists only here. The gateway dials it
//! through a TCP forwarder the test can cut, and a stub plugin named like the provider takes the
//! events. Jobs are only queued, never run: what is checked is the queue and the relay's acks.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::future::BoxFuture as PluginFuture;
use jian_channel_api::Backoff;
use jian_plugin_api::{AccountContext, AccountRef, Permission, Plugin, PluginRegistry, ToolDef};
use jian_protocol::relay::ProviderId;
use jian_relay::{
    BoxFuture, Clock, Delivery, Exchange, ExchangeRequest, KeyId, Provider, ProviderApp,
    ProviderCtx, Providers, RelayError, RelayState, RelayStore, Secret, StartRequest, Webhook,
    WebhookOutcome, router,
};
use jian_server::testing::{Gateway, http_request};
use jian_server::{LinkEnd, PLUGIN_WEBHOOK_KIND, Plugins, RelayClient, Settings, run_link};
use jian_store::{
    ConnectorAccount, ConnectorAccountId, ConnectorAccountState, ConnectorScope,
    NewConnectorAccount, TenantCtx,
};
use jian_testkit::TestDatabase;
use serde_json::{Value, json};
use sqlx::{Connection as _, PgConnection};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
/// The relay's manual clock starts here, in seconds.
const NOW: i64 = 1_800_000_000;
/// How long a test waits for something that should happen.
const WAIT: Duration = Duration::from_secs(15);
/// How long a test listens for something that should not happen.
const QUIET: Duration = Duration::from_millis(500);

/// The relay's side: takes every webhook as verified, about the external ids its JSON body lists
/// in `ids`. A body with `lifecycle` (`removed`, `suspended`, `resumed`…) says those bindings
/// changed instead, as an uninstall or a suspension at the provider would.
struct Open;

impl Provider for Open {
    fn authorize_url(
        &self,
        _ctx: &ProviderCtx<'_>,
        _request: &StartRequest<'_>,
    ) -> Result<String, RelayError> {
        Err(RelayError::Unsupported {
            operation: "sign-in",
        })
    }

    fn exchange<'a>(
        &'a self,
        _ctx: &'a ProviderCtx<'a>,
        _request: ExchangeRequest<'a>,
    ) -> BoxFuture<'a, Result<Exchange, RelayError>> {
        Box::pin(async { Err(RelayError::AccessNotProven) })
    }

    fn verify_webhook(
        &self,
        _ctx: &ProviderCtx<'_>,
        webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        let body: Value = serde_json::from_slice(webhook.body).unwrap();
        let external_ids = body["ids"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|id| id.as_str().unwrap().to_owned())
            .collect();
        if let Some(reason) = body.get("lifecycle") {
            return Ok(WebhookOutcome::Unbind {
                external_ids,
                reason: serde_json::from_value(reason.clone()).unwrap(),
            });
        }
        Ok(WebhookOutcome::Deliver(Delivery {
            external_ids,
            delivery_id: None,
        }))
    }
}

/// The gateway's side: the plugin of the same name, which reads the account and the delivery id
/// from the body the relay passes on byte for byte.
struct OpenPlugin;

impl Plugin for OpenPlugin {
    fn id(&self) -> &'static str {
        "open"
    }
    fn name(&self) -> &'static str {
        "Open"
    }
    fn kinds(&self) -> &'static [&'static str] {
        &["token"]
    }
    fn permissions(&self) -> &'static [Permission] {
        &[]
    }
    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        Vec::new()
    }
    fn call<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _tool: &'a str,
        _input: &'a Value,
    ) -> PluginFuture<'a, Result<String, jian_plugin_api::ToolError>> {
        Box::pin(async { Ok(String::new()) })
    }
    fn external_id(&self, request: &jian_plugin_api::WebhookRequest) -> Option<String> {
        let body: Value = serde_json::from_slice(&request.body).ok()?;
        body["ids"][0].as_str().map(str::to_owned)
    }
    fn delivery_id(&self, request: &jian_plugin_api::WebhookRequest) -> Option<String> {
        let body: Value = serde_json::from_slice(&request.body).ok()?;
        body["delivery"].as_str().map(str::to_owned)
    }
}

/// A TCP forwarder between the gateway and the relay: [`Forwarder::cut`] drops every connection
/// it carries, as a network that fails would, and it keeps accepting new ones.
struct Forwarder {
    addr: SocketAddr,
    accepted: Arc<AtomicUsize>,
    pipes: Arc<Mutex<Vec<JoinHandle<()>>>>,
}

impl Forwarder {
    async fn start(target: SocketAddr) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let accepted = Arc::new(AtomicUsize::new(0));
        let pipes: Arc<Mutex<Vec<JoinHandle<()>>>> = Arc::default();
        let (counting, holding) = (accepted.clone(), pipes.clone());
        tokio::spawn(async move {
            while let Ok((mut inbound, _)) = listener.accept().await {
                counting.fetch_add(1, Ordering::SeqCst);
                let pipe = tokio::spawn(async move {
                    if let Ok(mut outbound) = TcpStream::connect(target).await {
                        let _ = tokio::io::copy_bidirectional(&mut inbound, &mut outbound).await;
                    }
                });
                holding.lock().unwrap().push(pipe);
            }
        });
        Self {
            addr,
            accepted,
            pipes,
        }
    }

    fn accepted(&self) -> usize {
        self.accepted.load(Ordering::SeqCst)
    }

    fn cut(&self) {
        for pipe in self.pipes.lock().unwrap().drain(..) {
            pipe.abort();
        }
    }
}

/// A gateway with one tenant, linked through a forwarder to a relay that issued it a key.
struct World {
    gateway: Gateway,
    tenant: TenantCtx,
    /// The tenant's owner token.
    owner: String,
    relay_db: TestDatabase,
    relay: RelayState,
    relay_addr: SocketAddr,
    key: KeyId,
    forwarder: Forwarder,
    stop: CancellationToken,
    link: Option<JoinHandle<LinkEnd>>,
}

impl World {
    async fn start() -> Self {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let relay_db = TestDatabase::create(SCRATCH).await;
        let store = RelayStore::connect(&relay_db.url, 4).await.unwrap();
        store.migrate().await.unwrap();
        let (key, secret) = store
            .issue_key("gateway", "https://gateway.example")
            .await
            .unwrap();
        let config = jian_relay::RelayConfig {
            database_url: relay_db.url.clone(),
            max_connections: 4,
            public_origin: "https://relay.example".to_owned(),
            state_secret: Secret::new("synthetic-state-secret"),
            providers: Providers::new().with(
                ProviderId::try_from("open").unwrap(),
                Arc::new(Open),
                ProviderApp {
                    config: Value::Null,
                    secrets: BTreeMap::new(),
                },
            ),
        };
        let relay = RelayState::new(config, store, reqwest::Client::new(), Clock::manual(NOW));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay_addr = listener.local_addr().unwrap();
        let served = router(relay.clone());
        tokio::spawn(async move { axum::serve(listener, served).await });

        let forwarder = Forwarder::start(relay_addr).await;
        // The plugins' calls go straight to the relay, so cutting the link leaves them be.
        let calls = jian_server::RelayConfig::new(
            &format!("http://{relay_addr}"),
            Secret::new(secret.expose()),
        )
        .unwrap();
        let plugins = Plugins::new(PluginRegistry::new().with(Arc::new(OpenPlugin)))
            .with_relay(RelayClient::new(Arc::new(calls)));
        let gateway = Gateway::start_with_plugin_set(Settings::default(), plugins).await;
        let (owner, tenant) = gateway
            .tenant(&format!("acme{}", jian_testkit::unique()))
            .await;
        let linked =
            jian_server::RelayConfig::new(&format!("http://{}", forwarder.addr), secret).unwrap();
        let stop = CancellationToken::new();
        let link = tokio::spawn(run_link(
            Arc::new(linked),
            gateway.state.clone(),
            Backoff::new(Duration::from_millis(50), Duration::from_millis(200)),
            stop.clone(),
        ));
        Self {
            gateway,
            tenant,
            owner,
            relay_db,
            relay,
            relay_addr,
            key,
            forwarder,
            stop,
            link: Some(link),
        }
    }

    async fn relay_conn(&self) -> PgConnection {
        PgConnection::connect(self.relay_db.url.expose())
            .await
            .unwrap()
    }

    /// Binds `external_id` to `tenant` at the relay, as a finished connect would have.
    async fn bind(&self, tenant: &str, external_id: &str) {
        sqlx::query(
            "INSERT INTO relay.bindings (id, key_id, tenant, provider, external_id) \
             VALUES ('rb_' || md5(random()::text), $1, $2, 'open', $3)",
        )
        .bind(self.key.as_str())
        .bind(tenant)
        .bind(external_id)
        .execute(&mut self.relay_conn().await)
        .await
        .unwrap();
    }

    /// Binds `external_id` to the gateway's tenant and gives the tenant its account.
    async fn connected(&self, external_id: &str) -> ConnectorAccount {
        self.bind(self.tenant.id().as_str(), external_id).await;
        self.account_in(&self.tenant, external_id).await
    }

    /// An account of `open` in `tenant` about `external_id`, with a secret, as a connect makes.
    async fn account_in(&self, tenant: &TenantCtx, external_id: &str) -> ConnectorAccount {
        self.gateway
            .db
            .create_connector_account(
                tenant,
                &NewConnectorAccount {
                    unique_name: false,
                    plugin: "open".to_owned(),
                    kind: "token".to_owned(),
                    name: format!("open {external_id}"),
                    scope: ConnectorScope::Shared,
                    config: json!({ "externalId": external_id }),
                },
                Some(&jian_store::secrets::Secret::new(
                    "synthetic-account-secret",
                )),
            )
            .await
            .unwrap()
    }

    /// The provider tells the relay the binding of `external_id` changed, for `reason`.
    async fn lifecycle(&self, external_id: &str, reason: &str) {
        let answer = reqwest::Client::new()
            .post(format!("http://{}/v1/webhook/open", self.relay_addr))
            .header("content-type", "application/json")
            .body(json!({ "ids": [external_id], "lifecycle": reason }).to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(answer.status(), reqwest::StatusCode::OK);
    }

    /// The account `id` of `tenant` as it is now, `None` once deleted.
    async fn account(
        &self,
        tenant: &TenantCtx,
        id: &ConnectorAccountId,
    ) -> Option<ConnectorAccount> {
        self.gateway.db.connector_account(tenant, id).await.unwrap()
    }

    /// Waits until the account `id` of the gateway's tenant is in `state`, or gone for `None`.
    async fn until_account(&self, id: &ConnectorAccountId, state: Option<ConnectorAccountState>) {
        let deadline = tokio::time::Instant::now() + WAIT;
        while self.account(&self.tenant, id).await.map(|a| a.state) != state {
            assert!(
                tokio::time::Instant::now() < deadline,
                "the account never became {state:?}"
            );
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    }

    /// How many bindings of `external_id` the relay holds.
    async fn bindings(&self, external_id: &str) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM relay.bindings WHERE external_id = $1")
            .bind(external_id)
            .fetch_one(&mut self.relay_conn().await)
            .await
            .unwrap()
    }

    /// The provider calls the relay's webhook about `external_id`, as delivery `delivery`.
    async fn webhook(&self, external_id: &str, delivery: &str) {
        let answer = reqwest::Client::new()
            .post(format!("http://{}/v1/webhook/open", self.relay_addr))
            .header("content-type", "application/json")
            .body(json!({ "ids": [external_id], "delivery": delivery }).to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(answer.status(), reqwest::StatusCode::OK);
    }

    /// The events no gateway acked yet. A sweep deletes acked rows only, so a row gone was acked.
    async fn unacked(&self) -> i64 {
        sqlx::query_scalar(
            "SELECT count(*) FROM relay.outbox WHERE kind = 'event' AND acked_at IS NULL",
        )
        .fetch_one(&mut self.relay_conn().await)
        .await
        .unwrap()
    }

    async fn until_unacked(&self, count: i64) {
        let deadline = tokio::time::Instant::now() + WAIT;
        while self.unacked().await != count {
            assert!(
                tokio::time::Instant::now() < deadline,
                "the events were never acked down to {count}"
            );
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    }

    async fn until_accepted(&self, count: usize) {
        let deadline = tokio::time::Instant::now() + WAIT;
        while self.forwarder.accepted() < count {
            assert!(
                tokio::time::Instant::now() < deadline,
                "the gateway never dialled the relay {count} times"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// How many `plugin.webhook` jobs the gateway has queued.
    async fn jobs(&self) -> usize {
        jian_testkit::job_rows(&self.gateway.url, PLUGIN_WEBHOOK_KIND)
            .await
            .len()
    }

    async fn finish(mut self) {
        self.stop.cancel();
        if let Some(link) = self.link.take() {
            let end = tokio::time::timeout(WAIT, link).await.unwrap().unwrap();
            assert_eq!(end, LinkEnd::Stopped);
        }
        self.gateway.stop().await;
        self.relay_db.remove().await;
    }
}

#[tokio::test]
async fn an_event_is_acked_only_after_its_job_is_queued() {
    let world = World::start().await;
    world.connected("ext-1").await;

    world.webhook("ext-1", "d-1").await;
    world.until_unacked(0).await;

    // The ack is sent once the job is in the queue, so the job is there the moment it shows.
    let rows = jian_testkit::job_rows(&world.gateway.url, PLUGIN_WEBHOOK_KIND).await;
    assert_eq!(rows.len(), 1);
    let payload: Value = serde_json::from_str(&rows[0].2).unwrap();
    assert_eq!(payload["plugin"], "open");
    assert_eq!(payload["delivery"], "d-1");
    world.finish().await;
}

#[tokio::test]
async fn a_redelivered_event_queues_nothing_new() {
    let world = World::start().await;
    world.connected("ext-1").await;

    // Two events with one provider delivery id: a repeat, whatever the relay's own ids.
    world.webhook("ext-1", "d-1").await;
    world.webhook("ext-1", "d-1").await;
    world.until_unacked(0).await;
    assert_eq!(world.jobs().await, 1);

    world.webhook("ext-1", "d-2").await;
    world.until_unacked(0).await;
    assert_eq!(world.jobs().await, 2);
    world.finish().await;
}

#[tokio::test]
async fn an_event_for_a_tenant_this_database_does_not_hold_is_acked_and_dropped() {
    let world = World::start().await;
    world
        .bind(&format!("ghost{}", jian_testkit::unique()), "ext-9")
        .await;

    world.webhook("ext-9", "d-1").await;
    world.until_unacked(0).await;
    assert_eq!(world.jobs().await, 0);
    world.finish().await;
}

#[tokio::test]
async fn the_link_reconnects_after_the_relay_drops_it() {
    let world = World::start().await;
    world.connected("ext-1").await;
    world.webhook("ext-1", "d-1").await;
    world.until_unacked(0).await;
    assert_eq!(world.forwarder.accepted(), 1);

    world.forwarder.cut();
    world.until_accepted(2).await;
    world.webhook("ext-1", "d-2").await;
    world.until_unacked(0).await;
    assert_eq!(world.jobs().await, 2);
    world.finish().await;
}

#[tokio::test]
async fn a_malformed_frame_closes_the_link_and_it_reconnects() {
    let world = World::start().await;
    world.connected("ext-1").await;
    world.until_accepted(1).await;

    // A row bigger than any webhook the relay lets in: its frame still fits the link, but its
    // body is over what an event may carry, so the gateway cannot read it.
    let oversized = vec![b'x'; 5 * 1024 * 1024 + 512 * 1024];
    sqlx::query(
        "INSERT INTO relay.outbox (id, key_id, tenant, provider, kind, created_at, body) \
         VALUES ('ev_oversized', $1, $2, 'open', 'event', to_timestamp($3::bigint), $4)",
    )
    .bind(world.key.as_str())
    .bind(world.tenant.id().as_str())
    .bind(NOW)
    .bind(oversized)
    .execute(&mut world.relay_conn().await)
    .await
    .unwrap();
    world.relay.sweep().await.unwrap();

    world.until_accepted(2).await;
    world.webhook("ext-1", "d-1").await;
    // The unreadable event stays unacked; the one after it is queued over the new socket.
    world.until_unacked(1).await;
    assert_eq!(world.jobs().await, 1);
    world.finish().await;
}

#[tokio::test]
async fn a_revoked_key_ends_the_link_and_it_does_not_reconnect() {
    let mut world = World::start().await;
    world.connected("ext-1").await;
    world.webhook("ext-1", "d-1").await;
    world.until_unacked(0).await;

    let store = RelayStore::connect(&world.relay_db.url, 2).await.unwrap();
    assert!(store.revoke_key(&world.key).await.unwrap());
    store.close().await;

    let link = world.link.take().unwrap();
    let end = tokio::time::timeout(WAIT, link).await.unwrap().unwrap();
    assert_eq!(end, LinkEnd::Revoked);
    tokio::time::sleep(QUIET).await;
    assert_eq!(world.forwarder.accepted(), 1, "the gateway dialled again");
    world.finish().await;
}

#[tokio::test]
async fn an_uninstall_deletes_the_account_and_its_secret() {
    let world = World::start().await;
    let gone = world.connected("ext-1").await;
    let kept = world.connected("ext-2").await;

    world.lifecycle("ext-1", "removed").await;
    world.until_account(&gone.id, None).await;
    let secret = world
        .gateway
        .db
        .connector_account_secret(&world.tenant, &gone.id)
        .await
        .unwrap();
    assert!(secret.is_none());
    let other = world.account(&world.tenant, &kept.id).await.unwrap();
    assert_eq!(other.state, ConnectorAccountState::Active);
    world.finish().await;
}

#[tokio::test]
async fn a_suspension_makes_the_account_inert_and_a_resume_revives_it() {
    let world = World::start().await;
    let account = world.connected("ext-1").await;

    world.lifecycle("ext-1", "suspended").await;
    world
        .until_account(&account.id, Some(ConnectorAccountState::Suspended))
        .await;
    world.lifecycle("ext-1", "resumed").await;
    world
        .until_account(&account.id, Some(ConnectorAccountState::Active))
        .await;
    // Revived whole: an event reaches it again.
    world.webhook("ext-1", "d-1").await;
    world.until_unacked(0).await;
    assert_eq!(world.jobs().await, 1);
    world.finish().await;
}

#[tokio::test]
async fn a_binding_change_leaves_another_tenants_account_alone() {
    let world = World::start().await;
    let ours = world.connected("ext-1").await;
    // Another tenant has an account about the same external id, bound to it or not: the frame
    // names one tenant, and only that tenant's accounts change.
    let (_, other) = world
        .gateway
        .tenant(&format!("other{}", jian_testkit::unique()))
        .await;
    let theirs = world.account_in(&other, "ext-1").await;

    world.lifecycle("ext-1", "suspended").await;
    world
        .until_account(&ours.id, Some(ConnectorAccountState::Suspended))
        .await;
    world.lifecycle("ext-1", "revoked").await;
    world.until_account(&ours.id, None).await;
    let untouched = world.account(&other, &theirs.id).await.unwrap();
    assert_eq!(untouched.state, ConnectorAccountState::Active);
    let secret = world
        .gateway
        .db
        .connector_account_secret(&other, &theirs.id)
        .await
        .unwrap();
    assert!(secret.is_some());
    world.finish().await;
}

#[tokio::test]
async fn removing_an_account_unbinds_it_at_the_relay() {
    let world = World::start().await;
    let first = world.connected("ext-1").await;
    // Connected twice: the binding stays while one account still needs it.
    let second = world.account_in(&world.tenant, "ext-1").await;
    let remove = |id: ConnectorAccountId| {
        let world = &world;
        async move {
            let (status, body) = http_request(
                world.gateway.addr,
                "DELETE",
                &format!("/v1/connector-accounts/{id}"),
                Some(&world.owner),
                None,
            )
            .await;
            assert_eq!(status, 204, "{body}");
        }
    };

    remove(first.id).await;
    assert_eq!(world.bindings("ext-1").await, 1);
    remove(second.id).await;
    assert_eq!(world.bindings("ext-1").await, 0);
    world.finish().await;
}
