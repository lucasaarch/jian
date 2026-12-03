//! Provider webhooks into the outbox, over HTTP: the relay's router in process, a provider that
//! exists only here, Postgres.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use jian_protocol::relay::ProviderId;
use jian_protocol::relay::link::{MAX_EVENT_BODY_BYTES, UnboundReason};
use jian_relay::{
    BoxFuture, Challenge, Clock, Delivery, Exchange, ExchangeRequest, KeyId, Provider, ProviderApp,
    ProviderCtx, Providers, RelayConfig, RelayError, RelayState, RelayStore, Secret, StartRequest,
    Webhook, WebhookOutcome, router,
};
use jian_testkit::TestDb;
use reqwest::StatusCode;
use serde_json::{Value, json};
use sqlx::postgres::PgListener;
use sqlx::{Connection as _, PgConnection};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
const ORIGIN: &str = "https://home.example";
const SIGNING: &str = "synthetic-signing-secret";
const NOW: i64 = 1_800_000_000;

/// Signed by `x-sig` carrying the app's secret. A JSON body says what it means: `challenge` is
/// answered at once, `unbind` (with `reason`) ends bindings, `ignore` is of no interest, and
/// `ids` is an event about those external ids. It lets its event id through, and lists a
/// signature header too, which the relay must drop anyway.
struct Signed;

impl Provider for Signed {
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
        ctx: &ProviderCtx<'_>,
        webhook: &Webhook<'_>,
    ) -> Result<WebhookOutcome, RelayError> {
        let secret = ctx.app.secrets.get("signing").map(Secret::expose);
        let signed = webhook
            .headers
            .iter()
            .any(|(name, value)| name == "x-sig" && Some(value.as_str()) == secret);
        if !signed {
            return Err(RelayError::WebhookRefused("bad signature".into()));
        }
        let body: Value = serde_json::from_slice(webhook.body).unwrap_or(Value::Null);
        let ids = |field: &str| -> Vec<String> {
            body[field]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|id| id.as_str().map(str::to_owned))
                .collect()
        };
        Ok(if let Some(challenge) = body["challenge"].as_str() {
            WebhookOutcome::Reply(Challenge {
                status: 200,
                content_type: "text/plain".into(),
                body: challenge.as_bytes().to_vec(),
            })
        } else if body.get("unbind").is_some() {
            WebhookOutcome::Unbind {
                external_ids: ids("unbind"),
                reason: serde_json::from_value(body["reason"].clone()).unwrap(),
            }
        } else if body.get("ignore").is_some() {
            WebhookOutcome::Ignore
        } else {
            WebhookOutcome::Deliver(Delivery {
                external_ids: ids("ids"),
                delivery_id: None,
            })
        })
    }

    fn webhook_headers(&self) -> &'static [&'static str] {
        &["x-event-id", "x-delivery-signature"]
    }
}

/// One outbox row, as the link will read it.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord, sqlx::FromRow)]
struct Row {
    key_id: String,
    tenant: String,
    provider: String,
    kind: String,
    external_id: Option<String>,
    reason: Option<String>,
}

struct Relay {
    db: TestDb,
    store: RelayStore,
    base: String,
    http: reqwest::Client,
    key_id: KeyId,
}

impl Relay {
    async fn start() -> Self {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let db = TestDb::start(SCRATCH).await;
        let store = RelayStore::connect(&db.url, 4).await.unwrap();
        store.migrate().await.unwrap();
        let (key_id, _) = store.issue_key("home", ORIGIN).await.unwrap();
        let app = ProviderApp {
            config: Value::Null,
            secrets: BTreeMap::from([("signing".to_owned(), Secret::new(SIGNING))]),
        };
        let config = RelayConfig {
            database_url: db.url.clone(),
            max_connections: 4,
            public_origin: "https://relay.example".to_owned(),
            state_secret: Secret::new("synthetic-state-secret"),
            providers: Providers::new().with(provider(), Arc::new(Signed), app),
        };
        let state = RelayState::new(
            config,
            store.clone(),
            reqwest::Client::new(),
            Clock::manual(NOW),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router(state)).await });
        Self {
            db,
            store,
            base,
            http: reqwest::Client::new(),
            key_id,
        }
    }

    async fn conn(&self) -> PgConnection {
        PgConnection::connect(self.db.url.expose()).await.unwrap()
    }

    /// Binds `external_id` of `provider` to `tenant` of `key`, as a finished sign-in would.
    async fn bind(&self, key: &KeyId, tenant: &str, provider: &str, external_id: &str) {
        let mut conn = self.conn().await;
        let id: String = sqlx::query_scalar("SELECT 'rb_' || md5(random()::text)")
            .fetch_one(&mut conn)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO relay.bindings (id, key_id, tenant, provider, external_id) \
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(id)
        .bind(key.as_str())
        .bind(tenant)
        .bind(provider)
        .bind(external_id)
        .execute(&mut conn)
        .await
        .unwrap();
    }

    async fn send(&self, headers: &[(&str, &str)], body: Vec<u8>) -> reqwest::Response {
        let mut request = self
            .http
            .post(format!("{}/v1/webhook/signed", self.base))
            .body(body);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        request.send().await.unwrap()
    }

    async fn signed(&self, body: &Value) -> reqwest::Response {
        self.send(
            &[("x-sig", SIGNING), ("content-type", "application/json")],
            body.to_string().into_bytes(),
        )
        .await
    }

    async fn rows(&self) -> Vec<Row> {
        let mut conn = self.conn().await;
        let mut rows: Vec<Row> = sqlx::query_as(
            "SELECT key_id, tenant, provider, kind, external_id, reason FROM relay.outbox",
        )
        .fetch_all(&mut conn)
        .await
        .unwrap();
        rows.sort();
        rows
    }

    async fn bindings(&self, key: &KeyId) -> Vec<(String, String, String)> {
        let mut bindings: Vec<_> = self
            .store
            .list_bindings(key)
            .await
            .unwrap()
            .into_iter()
            .map(|b| (b.tenant, b.provider.as_str().to_owned(), b.external_id))
            .collect();
        bindings.sort();
        bindings
    }
}

fn provider() -> ProviderId {
    ProviderId::try_from("signed").unwrap()
}

fn event(key: &KeyId, tenant: &str) -> Row {
    Row {
        key_id: key.as_str().to_owned(),
        tenant: tenant.to_owned(),
        provider: "signed".to_owned(),
        kind: "event".to_owned(),
        external_id: None,
        reason: None,
    }
}

fn unbound(key: &KeyId, tenant: &str, external_id: &str, reason: &str) -> Row {
    Row {
        kind: "unbound".to_owned(),
        external_id: Some(external_id.to_owned()),
        reason: Some(reason.to_owned()),
        ..event(key, tenant)
    }
}

#[tokio::test]
async fn a_bad_signature_writes_nothing_and_answers_401() {
    let relay = Relay::start().await;
    relay
        .bind(&relay.key_id, "tenant-a", "signed", "ext-1")
        .await;
    let body = json!({ "ids": ["ext-1"] }).to_string().into_bytes();

    for headers in [vec![], vec![("x-sig", "not-the-secret")]] {
        let answer = relay.send(&headers, body.clone()).await;
        assert_eq!(answer.status(), StatusCode::UNAUTHORIZED, "{headers:?}");
    }

    assert_eq!(relay.rows().await, []);
}

#[tokio::test]
async fn a_challenge_without_a_signature_is_refused() {
    let relay = Relay::start().await;
    let challenge = json!({ "challenge": "synthetic-challenge" }).to_string();

    let unsigned = relay.send(&[], challenge.clone().into_bytes()).await;
    assert_eq!(unsigned.status(), StatusCode::UNAUTHORIZED);
    assert!(
        !unsigned
            .text()
            .await
            .unwrap()
            .contains("synthetic-challenge")
    );

    let signed = relay
        .signed(&serde_json::from_str(&challenge).unwrap())
        .await;
    assert_eq!(signed.status(), StatusCode::OK);
    assert_eq!(signed.headers()["content-type"], "text/plain");
    assert_eq!(signed.text().await.unwrap(), "synthetic-challenge");
    assert_eq!(relay.rows().await, [], "a challenge reached the outbox");
}

#[tokio::test]
async fn one_delivery_makes_one_row_per_bound_tenant() {
    let relay = Relay::start().await;
    let (other_key, _) = relay.store.issue_key("other", ORIGIN).await.unwrap();
    relay
        .bind(&relay.key_id, "tenant-a", "signed", "ext-1")
        .await;
    relay
        .bind(&relay.key_id, "tenant-b", "signed", "ext-1")
        .await;
    // Bound through both external ids of the delivery: still one copy.
    relay
        .bind(&relay.key_id, "tenant-a", "signed", "ext-2")
        .await;
    relay.bind(&other_key, "tenant-c", "signed", "ext-1").await;
    // The same external id at another provider, and another external id: not this delivery's.
    relay
        .bind(&relay.key_id, "tenant-d", "elsewhere", "ext-1")
        .await;
    relay
        .bind(&relay.key_id, "tenant-e", "signed", "ext-9")
        .await;
    let body = json!({ "ids": ["ext-1", "ext-2"] });

    assert_eq!(relay.signed(&body).await.status(), StatusCode::OK);

    let mut expected = vec![
        event(&relay.key_id, "tenant-a"),
        event(&relay.key_id, "tenant-b"),
        event(&other_key, "tenant-c"),
    ];
    expected.sort();
    assert_eq!(relay.rows().await, expected);
    let mut conn = relay.conn().await;
    let copies: Vec<(String, Vec<u8>)> = sqlx::query_as("SELECT id, body FROM relay.outbox")
        .fetch_all(&mut conn)
        .await
        .unwrap();
    let mut ids: Vec<&str> = copies.iter().map(|(id, _)| id.as_str()).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), 3, "each copy has its own event id: {ids:?}");
    assert!(ids.iter().all(|id| id.len() == 35 && id.starts_with("re_")));
    for (_, stored) in &copies {
        assert_eq!(
            stored,
            body.to_string().as_bytes(),
            "the body is kept byte for byte"
        );
    }
}

#[tokio::test]
async fn a_payload_of_an_unbound_external_id_makes_no_row() {
    let relay = Relay::start().await;
    relay
        .bind(&relay.key_id, "tenant-a", "signed", "ext-1")
        .await;

    let answer = relay.signed(&json!({ "ids": ["ext-unknown"] })).await;
    let ignored = relay.signed(&json!({ "ignore": true })).await;

    assert_eq!(answer.status(), StatusCode::OK, "the provider is acked");
    assert_eq!(ignored.status(), StatusCode::OK);
    assert_eq!(relay.rows().await, []);
}

#[tokio::test]
async fn a_body_over_the_limit_is_refused_without_a_row() {
    let relay = Relay::start().await;
    relay
        .bind(&relay.key_id, "tenant-a", "signed", "ext-1")
        .await;
    let headers = [("x-sig", SIGNING)];

    // Exactly the limit is taken: a body that is not JSON still names no external id, so it
    // writes nothing either, but it is verified and acked.
    let at_limit = relay.send(&headers, vec![b' '; MAX_EVENT_BODY_BYTES]).await;
    let over = relay
        .send(&headers, vec![b' '; MAX_EVENT_BODY_BYTES + 1])
        .await;
    let unknown = relay
        .http
        .post(format!("{}/v1/webhook/nobody", relay.base))
        .header("x-sig", SIGNING)
        .body(json!({ "ids": ["ext-1"] }).to_string())
        .send()
        .await
        .unwrap();

    assert_eq!(at_limit.status(), StatusCode::OK);
    assert_eq!(over.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(unknown.status(), StatusCode::NOT_FOUND);
    assert_eq!(relay.rows().await, []);
}

#[tokio::test]
async fn only_the_listed_headers_reach_the_outbox() {
    let relay = Relay::start().await;
    relay
        .bind(&relay.key_id, "tenant-a", "signed", "ext-1")
        .await;

    let answer = relay
        .send(
            &[
                ("x-sig", SIGNING),
                ("content-type", "application/json"),
                ("x-event-id", "evt-1"),
                ("x-delivery-signature", "sha256=listed-but-a-signature"),
                ("x-forwarded-for", "203.0.113.9"),
                ("cookie", "session=synthetic"),
            ],
            json!({ "ids": ["ext-1"] }).to_string().into_bytes(),
        )
        .await;
    assert_eq!(answer.status(), StatusCode::OK);

    let mut conn = relay.conn().await;
    let headers: String = sqlx::query_scalar("SELECT headers::text FROM relay.outbox")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&headers).unwrap(),
        json!([
            ["content-type", "application/json"],
            ["x-event-id", "evt-1"]
        ])
    );
}

#[tokio::test]
async fn an_unbind_leaves_one_unbound_per_bound_tenant_and_removes_only_those_bindings() {
    let relay = Relay::start().await;
    let (other_key, _) = relay.store.issue_key("other", ORIGIN).await.unwrap();
    relay
        .bind(&relay.key_id, "tenant-a", "signed", "ext-1")
        .await;
    relay
        .bind(&relay.key_id, "tenant-a", "signed", "ext-2")
        .await;
    relay.bind(&other_key, "tenant-b", "signed", "ext-1").await;
    relay
        .bind(&relay.key_id, "tenant-c", "elsewhere", "ext-1")
        .await;

    let answer = relay
        .signed(&json!({ "unbind": ["ext-1"], "reason": UnboundReason::Removed }))
        .await;

    assert_eq!(answer.status(), StatusCode::OK);
    let mut expected = vec![
        unbound(&relay.key_id, "tenant-a", "ext-1", "removed"),
        unbound(&other_key, "tenant-b", "ext-1", "removed"),
    ];
    expected.sort();
    assert_eq!(relay.rows().await, expected);
    assert_eq!(
        relay.bindings(&relay.key_id).await,
        [
            ("tenant-a".into(), "signed".into(), "ext-2".into()),
            ("tenant-c".into(), "elsewhere".into(), "ext-1".into()),
        ]
    );
    assert_eq!(relay.bindings(&other_key).await, []);
}

#[tokio::test]
async fn a_suspended_binding_gets_no_event_until_it_resumes() {
    let relay = Relay::start().await;
    relay
        .bind(&relay.key_id, "tenant-a", "signed", "ext-1")
        .await;
    let delivery = json!({ "ids": ["ext-1"] });

    relay
        .signed(&json!({ "unbind": ["ext-1"], "reason": UnboundReason::Suspended }))
        .await;
    relay.signed(&delivery).await;
    assert_eq!(
        relay.rows().await,
        [unbound(&relay.key_id, "tenant-a", "ext-1", "suspended")]
    );
    assert_eq!(relay.bindings(&relay.key_id).await.len(), 1, "kept, inert");

    relay
        .signed(&json!({ "unbind": ["ext-1"], "reason": UnboundReason::Resumed }))
        .await;
    relay.signed(&delivery).await;
    let mut expected = vec![
        unbound(&relay.key_id, "tenant-a", "ext-1", "suspended"),
        unbound(&relay.key_id, "tenant-a", "ext-1", "resumed"),
        event(&relay.key_id, "tenant-a"),
    ];
    expected.sort();
    assert_eq!(relay.rows().await, expected);
}

#[tokio::test]
async fn a_revoked_key_gets_no_row() {
    let relay = Relay::start().await;
    let (revoked, _) = relay.store.issue_key("gone", ORIGIN).await.unwrap();
    relay.bind(&revoked, "tenant-a", "signed", "ext-1").await;
    relay.store.revoke_key(&revoked).await.unwrap();

    relay.signed(&json!({ "ids": ["ext-1"] })).await;

    assert_eq!(relay.rows().await, []);
}

#[tokio::test]
async fn a_written_row_notifies_relay_outbox() {
    let relay = Relay::start().await;
    relay
        .bind(&relay.key_id, "tenant-a", "signed", "ext-1")
        .await;
    let mut listener = PgListener::connect(relay.db.url.expose()).await.unwrap();
    listener.listen("relay_outbox").await.unwrap();

    relay.signed(&json!({ "ids": ["ext-1"] })).await;

    let woken = tokio::time::timeout(Duration::from_secs(10), listener.recv())
        .await
        .expect("no NOTIFY relay_outbox")
        .unwrap();
    assert_eq!(woken.channel(), "relay_outbox");
    // The row is committed by the time anyone hears of it.
    assert_eq!(relay.rows().await.len(), 1);
}
