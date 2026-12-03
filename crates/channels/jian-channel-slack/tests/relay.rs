//! The relay's side of Slack against a scripted Slack on a local port, never the real one: the
//! adapter on its own, and its events through the whole relay (router, Postgres).

#![cfg(feature = "relay")]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::post;
use axum::{Form, Json, Router};
use base64::Engine as _;
use jian_channel_slack::relay::{APP_ID, CLIENT_ID, CLIENT_SECRET, SIGNING_SECRET, SlackRelay};
use jian_protocol::relay::ProviderId;
use jian_protocol::relay::token::TokenPair;
use jian_relay::{
    Clock, ExchangeRequest, KeyId, Provider, ProviderApp, ProviderCtx, Providers, RelayConfig,
    RelayError, RelayState, RelayStore, Secret, StartRequest, router,
};
use jian_testkit::TestDb;
use reqwest::StatusCode;
use ring::hmac;
use serde_json::{Value, json};
use sqlx::{Connection as _, PgConnection};

const REDIRECT: &str = "https://relay.example/v1/callback/slack";
const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
const SIGNING: &str = "synthetic-slack-signing-secret";
const THE_APP: &str = "A0APP";
const TEAM: &str = "T0TEAM";
/// The relay's manual clock, in Unix seconds.
const NOW: i64 = 1_800_000_000;

/// What the scripted Slack was sent.
#[derive(Default)]
struct Seen {
    forms: Mutex<Vec<HashMap<String, String>>>,
    auth: Mutex<Vec<String>>,
}

/// `oauth.v2.access`: code `good` installs, `no-user` answers without the person who approved,
/// refresh token `rt-good` rotates; Slack answers every refusal with HTTP 200 and `ok: false`.
async fn access(
    State(seen): State<Arc<Seen>>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Json<Value> {
    seen.forms.lock().unwrap().push(form.clone());
    let auth = headers["authorization"].to_str().unwrap().to_owned();
    seen.auth.lock().unwrap().push(auth);
    let installed = json!({
        "ok": true,
        "access_token": "xoxe.xoxb-synthetic-bot",
        "refresh_token": "xoxe-1-synthetic-refresh",
        "expires_in": 43200,
        "token_type": "bot",
        "bot_user_id": "U0BOT",
        "app_id": "A0APP",
        "team": { "id": "T0TEAM", "name": "Example Workspace" },
        "authed_user": { "id": "U0PERSON" }
    });
    let answer = match (form.get("code"), form.get("refresh_token")) {
        (Some(code), _) if code == "good" => installed,
        (Some(code), _) if code == "no-user" => {
            let mut answer = installed;
            answer.as_object_mut().unwrap().remove("authed_user");
            answer
        }
        (Some(_), _) => json!({ "ok": false, "error": "invalid_code" }),
        (_, Some(token)) if token == "rt-good" => installed,
        (_, Some(token)) if token == "rt-weird" => {
            json!({ "ok": false, "error": "echoes rt-weird back" })
        }
        _ => json!({ "ok": false, "error": "invalid_refresh_token" }),
    };
    Json(answer)
}

async fn slack() -> (SlackRelay, Arc<Seen>) {
    let seen = Arc::new(Seen::default());
    let app = Router::new()
        .route("/oauth.v2.access", post(access))
        .with_state(seen.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (SlackRelay::new().with_api_base(base), seen)
}

fn app() -> ProviderApp {
    let mut config = json!({});
    config[CLIENT_ID] = json!("synthetic-client");
    config[APP_ID] = json!(THE_APP);
    ProviderApp {
        config,
        secrets: BTreeMap::from([
            (
                CLIENT_SECRET.to_owned(),
                Secret::new("synthetic-slack-secret"),
            ),
            (SIGNING_SECRET.to_owned(), Secret::new(SIGNING)),
        ]),
    }
}

fn http() -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::new()
}

async fn exchange(
    slack: &SlackRelay,
    query: &[(String, String)],
) -> Result<jian_relay::Exchange, RelayError> {
    let (http, app) = (http(), app());
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
        now: 0,
    };
    slack
        .exchange(
            &ctx,
            ExchangeRequest {
                query,
                code_verifier: "unused-by-slack",
                redirect_uri: REDIRECT,
                params: None,
            },
        )
        .await
}

async fn refresh(slack: &SlackRelay, token: &str) -> Result<TokenPair, RelayError> {
    let (http, app) = (http(), app());
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
        now: 0,
    };
    slack.refresh(&ctx, &Secret::new(token)).await
}

fn code(code: &str) -> Vec<(String, String)> {
    vec![("code".to_owned(), code.to_owned())]
}

#[test]
fn the_authorize_url_asks_for_the_bot_scopes_and_carries_the_state() {
    let (http, app) = (http(), app());
    let ctx = ProviderCtx {
        http: &http,
        app: &app,
        public_origin: "https://relay.example",
        now: 0,
    };
    let url = SlackRelay::new()
        .authorize_url(
            &ctx,
            &StartRequest {
                state: "signed.state",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                redirect_uri: REDIRECT,
                params: None,
            },
        )
        .unwrap();

    assert!(url.starts_with("https://slack.com/oauth/v2/authorize?"));
    let url = url::Url::parse(&url).unwrap();
    let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query["client_id"], "synthetic-client");
    assert_eq!(query["redirect_uri"], REDIRECT);
    assert_eq!(query["state"], "signed.state");
    assert!(query["scope"].contains("chat:write"));
    assert!(!url.as_str().contains("synthetic-slack-secret"));
}

#[tokio::test]
async fn an_exchange_binds_the_workspace_the_install_was_approved_in() {
    let (slack, seen) = slack().await;

    let exchange = exchange(&slack, &code("good")).await.unwrap();

    assert_eq!(exchange.external.id, "T0TEAM");
    assert_eq!(
        exchange.external.label.as_deref(),
        Some("Example Workspace")
    );
    assert_eq!(exchange.external.data["botUserId"], "U0BOT");
    assert_eq!(exchange.external.data["appId"], "A0APP");
    let tokens = exchange.tokens.unwrap();
    assert_eq!(tokens.access_token, "xoxe.xoxb-synthetic-bot");
    assert_eq!(
        tokens.refresh_token.as_deref(),
        Some("xoxe-1-synthetic-refresh")
    );
    assert!(tokens.expires_at.is_some());
    let form = seen.forms.lock().unwrap()[0].clone();
    assert_eq!(form["code"], "good");
    assert_eq!(form["redirect_uri"], REDIRECT);
    // The secret goes only in the Basic credentials, never in the form.
    assert!(
        !form
            .values()
            .any(|value| value.contains("synthetic-slack-secret"))
    );
    let basic =
        base64::engine::general_purpose::STANDARD.encode("synthetic-client:synthetic-slack-secret");
    assert_eq!(seen.auth.lock().unwrap()[0], format!("Basic {basic}"));
}

#[tokio::test]
async fn a_refused_code_a_cancelled_install_or_no_approver_proves_nothing() {
    let (slack, _) = slack().await;

    assert!(matches!(
        exchange(&slack, &code("spent")).await,
        Err(RelayError::AccessNotProven)
    ));
    let cancelled = vec![("error".to_owned(), "access_denied".to_owned())];
    assert!(matches!(
        exchange(&slack, &cancelled).await,
        Err(RelayError::AccessNotProven)
    ));
    assert!(matches!(
        exchange(&slack, &code("no-user")).await,
        Err(RelayError::AccessNotProven)
    ));
}

#[tokio::test]
async fn refresh_with_an_invalid_token_answers_refresh_invalid() {
    let (slack, seen) = slack().await;

    assert!(matches!(
        refresh(&slack, "rt-spent").await,
        Err(RelayError::RefreshInvalid)
    ));
    // An error Slack does not name as the token's is not repeated back: it could echo input.
    match refresh(&slack, "rt-weird").await {
        Err(RelayError::Provider { reason, .. }) => assert!(!reason.contains("rt-weird")),
        other => panic!("expected a provider failure, got {:?}", other.err()),
    }
    let pair = refresh(&slack, "rt-good").await.unwrap();
    assert_eq!(pair.access_token, "xoxe.xoxb-synthetic-bot");
    assert_eq!(
        pair.refresh_token.as_deref(),
        Some("xoxe-1-synthetic-refresh")
    );
    let form = seen.forms.lock().unwrap()[2].clone();
    assert_eq!(form["grant_type"], "refresh_token");
    assert_eq!(form["refresh_token"], "rt-good");
}

/// Slack's `X-Slack-Signature` of `body` sent at `timestamp`, under `secret`.
fn slack_signature(secret: &str, timestamp: i64, body: &[u8]) -> String {
    let mut base = format!("v0:{timestamp}:").into_bytes();
    base.extend_from_slice(body);
    let tag = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()), &base);
    let mut signature = String::from("v0=");
    for byte in tag.as_ref() {
        write!(signature, "{byte:02x}").unwrap();
    }
    signature
}

/// The whole relay with Slack registered, on a manual clock, and one key.
struct Relay {
    db: TestDb,
    base: String,
    http: reqwest::Client,
    key_id: KeyId,
}

impl Relay {
    async fn start() -> Self {
        let db = TestDb::start(SCRATCH).await;
        let store = RelayStore::connect(&db.url, 4).await.unwrap();
        store.migrate().await.unwrap();
        let (key_id, _) = store
            .issue_key("home", "https://home.example")
            .await
            .unwrap();
        let config = RelayConfig {
            database_url: db.url.clone(),
            max_connections: 4,
            public_origin: "https://relay.example".to_owned(),
            state_secret: Secret::new("synthetic-state-secret"),
            providers: Providers::new().with(
                ProviderId::try_from("slack").unwrap(),
                Arc::new(SlackRelay::new()),
                app(),
            ),
        };
        let state = RelayState::new(config, store, http(), Clock::manual(NOW));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router(state)).await });
        Self {
            db,
            base,
            http: http(),
            key_id,
        }
    }

    async fn conn(&self) -> PgConnection {
        PgConnection::connect(self.db.url.expose()).await.unwrap()
    }

    /// Binds `TEAM` to `tenant`, as a finished install would.
    async fn bind(&self, tenant: &str) {
        sqlx::query(
            "INSERT INTO relay.bindings (id, key_id, tenant, provider, external_id) \
             VALUES ('rb_' || md5(random()::text), $1, $2, 'slack', $3)",
        )
        .bind(self.key_id.as_str())
        .bind(tenant)
        .bind(TEAM)
        .execute(&mut self.conn().await)
        .await
        .unwrap();
    }

    /// `body` posted to the relay's webhook route with these Slack signing headers, if any.
    async fn send(&self, body: &Value, signed: Option<(i64, String)>) -> reqwest::Response {
        let mut request = self
            .http
            .post(format!("{}/v1/webhook/slack", self.base))
            .header("content-type", "application/json")
            .body(body.to_string());
        if let Some((timestamp, signature)) = signed {
            request = request
                .header("x-slack-request-timestamp", timestamp.to_string())
                .header("x-slack-signature", signature);
        }
        request.send().await.unwrap()
    }

    /// `body` signed with the app's signing secret, now.
    async fn signed(&self, body: &Value) -> reqwest::Response {
        let signature = slack_signature(SIGNING, NOW, body.to_string().as_bytes());
        self.send(body, Some((NOW, signature))).await
    }

    /// `(tenant, kind, reason)` of every outbox row.
    async fn outbox(&self) -> Vec<(String, String, Option<String>)> {
        sqlx::query_as("SELECT tenant, kind, reason FROM relay.outbox ORDER BY tenant, kind")
            .fetch_all(&mut self.conn().await)
            .await
            .unwrap()
    }
}

fn event_callback(event: &Value) -> Value {
    json!({
        "type": "event_callback", "api_app_id": THE_APP, "team_id": TEAM,
        "event_id": "Ev0SYNTHETIC", "event": event,
    })
}

#[tokio::test]
async fn slack_url_verification_never_reaches_the_outbox() {
    let relay = Relay::start().await;
    relay.bind("tenant-a").await;
    let verification = json!({
        "type": "url_verification", "token": "legacy", "challenge": "synthetic-challenge-3eZbrw1aBm",
    });

    let answer = relay.signed(&verification).await;

    assert_eq!(answer.status(), StatusCode::OK);
    assert_eq!(answer.headers()["content-type"], "application/json");
    let body: Value = answer.json().await.unwrap();
    assert_eq!(
        body,
        json!({ "challenge": "synthetic-challenge-3eZbrw1aBm" })
    );
    assert_eq!(relay.outbox().await, []);
}

#[tokio::test]
async fn a_challenge_without_a_signature_is_refused() {
    let relay = Relay::start().await;
    let verification = json!({ "type": "url_verification", "challenge": "synthetic-challenge" });
    let body = verification.to_string();

    let unsigned = relay.send(&verification, None).await;
    let forged = relay
        .send(
            &verification,
            Some((NOW, slack_signature("not-the-secret", NOW, body.as_bytes()))),
        )
        .await;
    // Signed, but six minutes old by the relay's clock.
    let stale = NOW - 6 * 60;
    let replayed = relay
        .send(
            &verification,
            Some((stale, slack_signature(SIGNING, stale, body.as_bytes()))),
        )
        .await;

    for answer in [unsigned, forged, replayed] {
        assert_eq!(answer.status(), StatusCode::UNAUTHORIZED);
        let text = answer.text().await.unwrap();
        assert!(!text.contains("synthetic-challenge"), "{text}");
    }
    assert_eq!(relay.outbox().await, []);
}

#[tokio::test]
async fn an_event_reaches_the_bound_team_and_only_for_this_app() {
    let relay = Relay::start().await;
    relay.bind("tenant-a").await;
    let message = event_callback(&json!({ "type": "message", "text": "hello" }));
    let mut other_app = message.clone();
    other_app["api_app_id"] = json!("A0OTHER");

    assert_eq!(
        relay.signed(&other_app).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(relay.signed(&message).await.status(), StatusCode::OK);

    assert_eq!(
        relay.outbox().await,
        [("tenant-a".to_owned(), "event".to_owned(), None)]
    );
}

#[tokio::test]
async fn an_uninstall_or_a_revoked_bot_token_unbinds_the_team() {
    let relay = Relay::start().await;
    relay.bind("tenant-a").await;
    // A person's token revoked leaves the app installed: an event like any other.
    let person = event_callback(&json!({
        "type": "tokens_revoked", "tokens": { "oauth": ["U0PERSON"], "bot": [] },
    }));
    assert_eq!(relay.signed(&person).await.status(), StatusCode::OK);
    let uninstalled = event_callback(&json!({ "type": "app_uninstalled" }));
    assert_eq!(relay.signed(&uninstalled).await.status(), StatusCode::OK);

    assert_eq!(
        relay.outbox().await,
        [
            ("tenant-a".to_owned(), "event".to_owned(), None),
            (
                "tenant-a".to_owned(),
                "unbound".to_owned(),
                Some("removed".to_owned())
            ),
        ]
    );

    relay.bind("tenant-b").await;
    let bot = event_callback(&json!({
        "type": "tokens_revoked", "tokens": { "bot": ["U0BOT"] },
    }));
    assert_eq!(relay.signed(&bot).await.status(), StatusCode::OK);
    let rows = relay.outbox().await;
    assert!(
        rows.contains(&(
            "tenant-b".to_owned(),
            "unbound".to_owned(),
            Some("revoked".to_owned())
        )),
        "{rows:?}"
    );
}
