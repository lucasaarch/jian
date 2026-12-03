//! The `/v1/link` socket and the delivery of the outbox over it: the relay's router in process
//! on a local listener, a WebSocket client in the test, a provider that exists only here,
//! Postgres. Times move on a manual clock; waits are for a condition, with a short timeout.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt as _, StreamExt as _};
use jian_protocol::relay::ProviderId;
use jian_protocol::relay::link::{
    CLOSE_KEY_REVOKED, CONTROL_STREAM, LINK_PATH, LINK_PROTOCOL_VERSION, LinkFrame, LinkKind,
    MAX_LINK_FRAME_BYTES, RelayEvent, UnboundReason, decode_frame, encode_frame,
};
use jian_relay::{
    BoxFuture, Clock, Delivery, Exchange, ExchangeRequest, KeyId, Provider, ProviderApp,
    ProviderCtx, Providers, RelayConfig, RelayError, RelayState, RelayStore, Secret, StartRequest,
    Webhook, WebhookOutcome, router,
};
use jian_testkit::TestDb;
use serde_json::{Value, json};
use sqlx::{Connection as _, PgConnection};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::http::{HeaderValue, StatusCode, header};
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::{self, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
const NOW: i64 = 1_800_000_000;
/// How long a test waits for something that should happen.
const WAIT: Duration = Duration::from_secs(5);
/// How long a test listens for something that should not happen.
const QUIET: Duration = Duration::from_millis(300);

/// Takes every webhook as verified. A JSON body says what it means: `ids` is an event about
/// those external ids, `unbind` (with `reason`) ends bindings.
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
        let ids = |field: &str| -> Vec<String> {
            body[field]
                .as_array()
                .into_iter()
                .flatten()
                .map(|id| id.as_str().unwrap().to_owned())
                .collect()
        };
        Ok(if body.get("unbind").is_some() {
            WebhookOutcome::Unbind {
                external_ids: ids("unbind"),
                reason: serde_json::from_value(body["reason"].clone()).unwrap(),
            }
        } else {
            WebhookOutcome::Deliver(Delivery {
                external_ids: ids("ids"),
                delivery_id: None,
            })
        })
    }
}

fn provider() -> ProviderId {
    ProviderId::try_from("open").unwrap()
}

/// One relay instance: its state, served on a local port.
struct Instance {
    state: RelayState,
    base: String,
}

impl Instance {
    async fn start(db: &TestDb, clock: &Clock) -> Self {
        let store = RelayStore::connect(&db.url, 4).await.unwrap();
        let app = ProviderApp {
            config: Value::Null,
            secrets: BTreeMap::new(),
        };
        let config = RelayConfig {
            database_url: db.url.clone(),
            max_connections: 4,
            public_origin: "https://relay.example".to_owned(),
            state_secret: Secret::new("synthetic-state-secret"),
            providers: Providers::new().with(provider(), Arc::new(Open), app),
        };
        let state = RelayState::new(config, store, reqwest::Client::new(), clock.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("127.0.0.1:{}", listener.local_addr().unwrap().port());
        let served = router(state.clone());
        tokio::spawn(async move { axum::serve(listener, served).await });
        Self { state, base }
    }

    /// Posts a webhook; the provider here takes any.
    async fn webhook(&self, body: Value) {
        let answer = reqwest::Client::new()
            .post(format!("http://{}/v1/webhook/open", self.base))
            .header("content-type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(answer.status(), reqwest::StatusCode::OK);
    }

    /// An event about `external_id`.
    async fn event(&self, external_id: &str) {
        self.webhook(json!({ "ids": [external_id] })).await;
    }

    /// The upgrade request, with `key` as its bearer when there is one.
    async fn dial(
        &self,
        key: Option<&str>,
    ) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, tungstenite::Error> {
        let mut request = format!("ws://{}{LINK_PATH}", self.base)
            .into_client_request()
            .unwrap();
        if let Some(key) = key {
            request.headers_mut().insert(
                header::AUTHORIZATION,
                HeaderValue::from_str(&format!("Bearer {key}")).unwrap(),
            );
        }
        tokio_tungstenite::connect_async(request)
            .await
            .map(|(ws, _)| ws)
    }

    /// A socket of `key` past the hellos.
    async fn link(&self, key: &Secret) -> Link {
        let ws = self.dial(Some(key.expose())).await.unwrap();
        let mut link = Link(ws);
        link.send(LinkKind::Hello {
            version: LINK_PROTOCOL_VERSION,
        })
        .await;
        let hello = link.next(WAIT).await.expect("the relay's hello");
        assert_eq!(
            hello.kind,
            LinkKind::Hello {
                version: LINK_PROTOCOL_VERSION
            }
        );
        link
    }
}

/// The gateway's side of a socket.
struct Link(WebSocketStream<MaybeTlsStream<TcpStream>>);

impl Link {
    async fn send(&mut self, kind: LinkKind) {
        let frame = LinkFrame {
            stream: CONTROL_STREAM,
            kind,
        };
        self.send_text(encode_frame(&frame).unwrap()).await;
    }

    async fn send_text(&mut self, text: String) {
        self.0.send(Message::text(text)).await.unwrap();
    }

    /// The next link frame within `wait`, or `None`.
    async fn next(&mut self, wait: Duration) -> Option<LinkFrame> {
        tokio::time::timeout(wait, async {
            loop {
                match self.0.next().await {
                    Some(Ok(Message::Text(text))) => return decode_frame(text.as_str()).unwrap(),
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                    other => panic!("expected a link frame, got {other:?}"),
                }
            }
        })
        .await
        .ok()
    }

    /// The next event within `wait`, or `None`.
    async fn event(&mut self, wait: Duration) -> Option<RelayEvent> {
        self.next(wait).await.map(|frame| match frame.kind {
            LinkKind::Event(event) => event,
            other => panic!("expected an event, got {other:?}"),
        })
    }

    async fn ack(&mut self, id: &str) {
        self.send(LinkKind::Ack { id: id.to_owned() }).await;
    }

    /// The close frame the relay ends the socket with. `None` when it ended without one.
    async fn closed(&mut self) -> Option<CloseFrame> {
        tokio::time::timeout(WAIT, async {
            loop {
                match self.0.next().await {
                    Some(Ok(Message::Close(frame))) => return frame,
                    Some(Ok(_)) => {}
                    Some(Err(_)) | None => return None,
                }
            }
        })
        .await
        .expect("the relay closes the socket")
    }
}

/// A database with two keys, `a` (tenant `tenant-a`, bound to `a-1`) and `b` (`tenant-b`, bound
/// to `b-1`), and a manual clock.
struct World {
    db: TestDb,
    clock: Clock,
    a: Secret,
    b: Secret,
}

impl World {
    async fn start() -> Self {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let db = TestDb::start(SCRATCH).await;
        let store = RelayStore::connect(&db.url, 2).await.unwrap();
        store.migrate().await.unwrap();
        let (a_id, a) = store.issue_key("a", "https://a.example").await.unwrap();
        let (b_id, b) = store.issue_key("b", "https://b.example").await.unwrap();
        store.close().await;
        let world = Self {
            db,
            clock: Clock::manual(NOW),
            a,
            b,
        };
        world.bind(&a_id, "tenant-a", "a-1").await;
        world.bind(&b_id, "tenant-b", "b-1").await;
        world
    }

    async fn instance(&self) -> Instance {
        Instance::start(&self.db, &self.clock).await
    }

    async fn conn(&self) -> PgConnection {
        PgConnection::connect(self.db.url.expose()).await.unwrap()
    }

    async fn bind(&self, key: &KeyId, tenant: &str, external_id: &str) {
        sqlx::query(
            "INSERT INTO relay.bindings (id, key_id, tenant, provider, external_id) \
             VALUES ('rb_' || md5(random()::text), $1, $2, 'open', $3)",
        )
        .bind(key.as_str())
        .bind(tenant)
        .bind(external_id)
        .execute(&mut self.conn().await)
        .await
        .unwrap();
    }

    /// The ids of the rows still in the outbox.
    async fn outbox(&self) -> Vec<String> {
        sqlx::query_scalar("SELECT id FROM relay.outbox ORDER BY id")
            .fetch_all(&mut self.conn().await)
            .await
            .unwrap()
    }
}

/// The id of the key `secret` is.
async fn key_id(world: &World, secret: &Secret) -> KeyId {
    let store = RelayStore::connect(&world.db.url, 2).await.unwrap();
    store.verify_key(secret.expose()).await.unwrap().unwrap()
}

/// Reads events from all of `links` until `count` arrived, then makes sure none comes after.
/// Answers how many times each event id arrived, and on which socket.
async fn gather(links: &mut [Link], count: usize) -> HashMap<String, Vec<usize>> {
    let mut seen: HashMap<String, Vec<usize>> = HashMap::new();
    let mut total = 0;
    let deadline = tokio::time::Instant::now() + WAIT;
    while total < count {
        assert!(
            tokio::time::Instant::now() < deadline,
            "only {total} of {count} events arrived"
        );
        for (index, link) in links.iter_mut().enumerate() {
            if let Some(event) = link.event(Duration::from_millis(20)).await {
                seen.entry(event.id).or_default().push(index);
                total += 1;
            }
        }
    }
    for link in links.iter_mut() {
        assert!(link.event(QUIET).await.is_none(), "an extra event arrived");
    }
    seen
}

#[tokio::test]
async fn an_event_goes_to_exactly_one_socket_of_the_key() {
    let world = World::start().await;
    let relay = world.instance().await;
    let mut links = vec![relay.link(&world.a).await, relay.link(&world.a).await];

    for _ in 0..10 {
        relay.event("a-1").await;
    }

    let seen = gather(&mut links, 10).await;
    assert_eq!(seen.len(), 10, "ten distinct events");
    assert!(seen.values().all(|sockets| sockets.len() == 1), "{seen:?}");
}

#[tokio::test]
async fn an_unacked_event_is_redelivered_after_sixty_seconds_to_any_socket_of_the_key() {
    let world = World::start().await;
    let relay = world.instance().await;
    let mut links = vec![relay.link(&world.a).await, relay.link(&world.a).await];
    relay.event("a-1").await;
    let first = gather(&mut links, 1).await;
    let id = first.keys().next().unwrap().clone();

    // Not yet: the wait is sixty seconds.
    world.clock.advance(59);
    relay.state.sweep().await.unwrap();
    for link in &mut links {
        assert!(link.event(QUIET).await.is_none());
    }

    world.clock.advance(1);
    relay.state.sweep().await.unwrap();
    let again = gather(&mut links, 1).await;
    let (again, sockets) = again.into_iter().next().unwrap();
    assert_eq!(again, id, "the same event, by its id");

    // Acked now: the sweep removes it, and it never comes back.
    let link = &mut links[sockets[0]];
    link.ack(&id).await;
    link.send(LinkKind::Ping { nonce: 1 }).await;
    assert_eq!(
        link.next(WAIT).await.unwrap().kind,
        LinkKind::Pong { nonce: 1 }
    );
    assert_eq!(relay.state.sweep().await.unwrap(), 1);
    assert_eq!(world.outbox().await, Vec::<String>::new());
    world.clock.advance(60);
    relay.state.sweep().await.unwrap();
    for link in &mut links {
        assert!(link.event(QUIET).await.is_none());
    }
}

#[tokio::test]
async fn rows_older_than_twenty_four_hours_are_dropped() {
    let world = World::start().await;
    let relay = world.instance().await;
    relay.event("a-1").await;
    let old = world.outbox().await;
    assert_eq!(old.len(), 1);

    world.clock.advance(24 * 60 * 60);
    relay.event("a-1").await;
    assert_eq!(relay.state.sweep().await.unwrap(), 1);
    let left = world.outbox().await;
    assert_eq!(left.len(), 1);
    assert_ne!(left, old);

    let mut link = relay.link(&world.a).await;
    let event = link.event(WAIT).await.expect("the fresh event");
    assert_eq!(vec![event.id], left);
    assert!(link.event(QUIET).await.is_none());
}

#[tokio::test]
async fn two_relay_instances_never_deliver_the_same_row_twice() {
    let world = World::start().await;
    let one = world.instance().await;
    let two = world.instance().await;
    let mut links = vec![
        one.link(&world.a).await,
        one.link(&world.a).await,
        two.link(&world.a).await,
        two.link(&world.a).await,
    ];

    for n in 0..20 {
        let relay = if n % 2 == 0 { &one } else { &two };
        relay.event("a-1").await;
    }

    let seen = gather(&mut links, 20).await;
    assert_eq!(seen.len(), 20, "twenty distinct events");
    assert!(seen.values().all(|sockets| sockets.len() == 1), "{seen:?}");
}

#[tokio::test]
async fn a_socket_of_one_key_never_sees_another_keys_events() {
    let world = World::start().await;
    let relay = world.instance().await;
    let mut a = relay.link(&world.a).await;

    // Alone on the relay, a's socket still does not get b's event: it waits for b.
    relay.event("b-1").await;
    assert!(a.event(QUIET).await.is_none());
    let mut b = relay.link(&world.b).await;
    let event = b.event(WAIT).await.expect("b's event");
    assert_eq!(event.tenant, "tenant-b");
    assert!(a.event(QUIET).await.is_none());

    // An ack from another key's socket counts for nothing: b's event comes back to b only.
    a.ack(&event.id).await;
    // The relay reads frames in order: an answered ping means the ack was handled.
    a.send(LinkKind::Ping { nonce: 7 }).await;
    assert_eq!(
        a.next(WAIT).await.unwrap().kind,
        LinkKind::Pong { nonce: 7 }
    );
    world.clock.advance(60);
    relay.state.sweep().await.unwrap();
    let again = b.event(WAIT).await.expect("b's event again");
    assert_eq!(again.id, event.id);
    assert!(a.event(QUIET).await.is_none());
}

#[tokio::test]
async fn an_unbound_arrives_as_an_unbound_frame_and_is_not_redelivered() {
    let world = World::start().await;
    let relay = world.instance().await;
    let mut link = relay.link(&world.a).await;

    relay
        .webhook(json!({ "unbind": ["a-1"], "reason": "removed" }))
        .await;

    let frame = link.next(WAIT).await.expect("the unbound");
    assert_eq!(
        frame,
        LinkFrame {
            stream: CONTROL_STREAM,
            kind: LinkKind::Unbound {
                provider: provider(),
                tenant: "tenant-a".to_owned(),
                external_id: "a-1".to_owned(),
                reason: UnboundReason::Removed,
            },
        }
    );
    world.clock.advance(60);
    assert_eq!(relay.state.sweep().await.unwrap(), 1);
    assert!(link.next(QUIET).await.is_none());
}

#[tokio::test]
async fn revoking_a_key_closes_its_open_link_sockets() {
    let world = World::start().await;
    let one = world.instance().await;
    let two = world.instance().await;
    let mut revoked = vec![one.link(&world.a).await, two.link(&world.a).await];
    let mut other = one.link(&world.b).await;

    // Straight through the store and with the clock and the sweep untouched: only the
    // notification can close the sockets this fast.
    let store = RelayStore::connect(&world.db.url, 2).await.unwrap();
    let a_id = key_id(&world, &world.a).await;
    assert!(store.revoke_key(&a_id).await.unwrap());

    for link in &mut revoked {
        let frame = link.closed().await.expect("a close frame");
        assert_eq!(u16::from(frame.code), CLOSE_KEY_REVOKED);
        assert_eq!(frame.reason.as_str(), "relay key revoked");
    }
    // The other key's socket lives on: it still answers and still gets its events.
    one.event("b-1").await;
    assert!(other.event(WAIT).await.is_some());
}

#[tokio::test]
async fn a_revoked_key_gets_no_more_events() {
    let world = World::start().await;
    let relay = world.instance().await;
    let mut link = relay.link(&world.a).await;
    let a_id = key_id(&world, &world.a).await;
    sqlx::query(
        "INSERT INTO relay.outbox (id, key_id, tenant, provider, kind, created_at) \
         VALUES ('ev_1', $1, 'tenant-a', 'open', 'event', to_timestamp($2::bigint))",
    )
    .bind(a_id.as_str())
    .bind(NOW)
    .execute(&mut world.conn().await)
    .await
    .unwrap();
    let store = RelayStore::connect(&world.db.url, 2).await.unwrap();
    store.revoke_key(&a_id).await.unwrap();

    // Closed, and a socket of the key that dials now is refused: nothing takes the row.
    assert!(link.closed().await.is_some());
    assert!(matches!(
        relay.dial(Some(world.a.expose())).await,
        Err(tungstenite::Error::Http(answer)) if answer.status() == StatusCode::UNAUTHORIZED
    ));
    world.clock.advance(1);
    relay.state.sweep().await.unwrap();
    assert!(
        world.outbox().await.is_empty(),
        "the sweep drops a revoked key's rows"
    );
}

#[tokio::test]
async fn a_bad_key_is_refused_before_the_upgrade() {
    let world = World::start().await;
    let relay = world.instance().await;
    let forged = format!("{}x", world.a.expose());

    for key in [None, Some("jrk_nothing.here"), Some(forged.as_str())] {
        match relay.dial(key).await {
            Err(tungstenite::Error::Http(answer)) => {
                assert_eq!(answer.status(), StatusCode::UNAUTHORIZED, "{key:?}");
            }
            other => panic!("expected a 401 for {key:?}, got {other:?}"),
        }
    }
}

#[tokio::test]
async fn an_oversized_frame_closes_the_socket() {
    let world = World::start().await;
    let relay = world.instance().await;
    let link = relay.link(&world.a).await;

    // Written by the client's side only, so the send cannot wait on a relay that stopped reading.
    let (mut sink, mut stream) = link.0.split();
    let oversized = "x".repeat(MAX_LINK_FRAME_BYTES + 1);
    tokio::spawn(async move { sink.send(Message::text(oversized)).await });

    let ended = tokio::time::timeout(WAIT, async {
        loop {
            match stream.next().await {
                Some(Ok(Message::Close(frame))) => return frame,
                Some(Ok(_)) => {}
                Some(Err(_)) | None => return None,
            }
        }
    })
    .await
    .expect("the relay closes the socket");
    // The relay stops reading at the frame's header, so the close frame comes before the reset of
    // a connection closed with unread bytes, and the client reads it first. Windows throws away
    // what it already received when that reset arrives, so there the frame can be lost; the relay
    // itself runs on Linux.
    match ended {
        Some(frame) => assert_eq!(
            (u16::from(frame.code), frame.reason.as_str()),
            (1009, "link frame larger than 8 MiB")
        ),
        None if cfg!(windows) => {}
        None => panic!("a close frame"),
    }

    // Nothing is delivered to it any more: the event waits for another socket.
    relay.event("a-1").await;
    let mut other = relay.link(&world.a).await;
    assert!(other.event(WAIT).await.is_some());
}

#[tokio::test]
async fn an_unreadable_or_unexpected_frame_closes_the_socket_with_a_reason() {
    let world = World::start().await;
    let relay = world.instance().await;

    // Before the hello.
    let mut link = Link(relay.dial(Some(world.a.expose())).await.unwrap());
    link.send(LinkKind::Ping { nonce: 1 }).await;
    let frame = link.closed().await.expect("a close frame");
    assert_eq!(
        (u16::from(frame.code), frame.reason.as_str()),
        (1002, "expected hello")
    );

    let mut link = Link(relay.dial(Some(world.a.expose())).await.unwrap());
    link.send(LinkKind::Hello { version: 99 }).await;
    let frame = link.closed().await.expect("a close frame");
    assert_eq!(u16::from(frame.code), 4001);

    // After it.
    let mut link = relay.link(&world.a).await;
    link.send_text("{not a frame".to_owned()).await;
    let frame = link.closed().await.expect("a close frame");
    assert_eq!(
        (u16::from(frame.code), frame.reason.as_str()),
        (1007, "unreadable link frame")
    );

    let mut link = relay.link(&world.a).await;
    link.send(LinkKind::Data {
        data: vec![1, 2, 3],
    })
    .await;
    let frame = link.closed().await.expect("a close frame");
    assert_eq!(
        (u16::from(frame.code), frame.reason.as_str()),
        (1002, "no such stream")
    );
}
