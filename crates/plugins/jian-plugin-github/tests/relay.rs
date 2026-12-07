//! The relay's side of GitHub against a scripted GitHub on a local port, never the real one: the
//! adapter on its own, and the whole relay (router, Postgres) with it registered.

#![cfg(feature = "relay")]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_plugin_github::relay::{
    APP_ID, CLIENT_ID, CLIENT_SECRET, GithubRelay, PRIVATE_KEY, SLUG, WEBHOOK_SECRET,
};
use jian_plugin_github::webhook::sign;
use jian_protocol::relay::{ProviderId, RefusalCode, RelayRefusal};
use jian_relay::{
    Clock, ExchangeRequest, KeyId, Provider, ProviderApp, ProviderCtx, Providers, RelayConfig,
    RelayError, RelayState, RelayStore, Secret, StartRequest, router,
};
use jian_testkit::TestDb;
use ring::digest::{SHA256, digest};
use serde_json::{Value, json};
use sqlx::{Connection as _, PgConnection};
use support::{KEY_PKCS1, KEY_PKCS8, valid_jwt};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
const PUBLIC: &str = "https://relay.example";
const REDIRECT: &str = "https://relay.example/v1/callback/github";
const ORIGIN: &str = "https://home.example";
const VERIFIER: &str = "a-synthetic-pkce-verifier-of-enough-length-0123456789";
/// The fixture key's App, as the scripted GitHub checks the JWT against.
const THE_APP: &str = "12345";
const PERSON_TOKEN: &str = "ghu_synthetic_person";
const STRANGER_TOKEN: &str = "ghu_synthetic_stranger";
const INSTALLATION_TOKEN: &str = "ghs_synthetic_installation_42";
const HOOK_SECRET: &str = "synthetic-webhook-secret";

/// What the scripted GitHub was sent.
#[derive(Default)]
struct Seen {
    forms: Mutex<Vec<HashMap<String, String>>>,
    /// (bearer, page) of every installations list asked for.
    pages: Mutex<Vec<(String, u32)>>,
    /// The installation of every token asked for with a JWT that verifies.
    mints: Mutex<Vec<String>>,
}

fn bearer(headers: &HeaderMap) -> String {
    headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or_default()
        .to_owned()
}

/// The OAuth token endpoint: `code-person` and `code-stranger` work, anything else is refused the
/// way GitHub does it, with a 200.
async fn oauth(
    State(seen): State<Arc<Seen>>,
    Form(form): Form<HashMap<String, String>>,
) -> Json<Value> {
    seen.forms.lock().unwrap().push(form.clone());
    if form["client_id"] != "Iv1.synthetic" || form["client_secret"] != "synthetic-github-secret" {
        return Json(json!({ "error": "incorrect_client_credentials" }));
    }
    match form["code"].as_str() {
        "code-person" => Json(json!({ "access_token": PERSON_TOKEN, "token_type": "bearer" })),
        "code-stranger" => Json(json!({ "access_token": STRANGER_TOKEN, "token_type": "bearer" })),
        _ => Json(json!({
            "error": "bad_verification_code",
            "error_description": "The code passed is incorrect or expired."
        })),
    }
}

fn installation(id: u64, login: &str) -> Value {
    json!({ "id": id, "account": { "login": login, "type": "Organization" } })
}

/// The person sees a hundred and one installations, 42 on the second page; the stranger sees
/// only 7.
async fn installations(
    State(seen): State<Arc<Seen>>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> (StatusCode, Json<Value>) {
    let who = bearer(&headers);
    let page: u32 = query["page"].parse().unwrap();
    assert_eq!(query["per_page"], "100");
    seen.pages.lock().unwrap().push((who.clone(), page));
    let listed: Vec<Value> = match (who.as_str(), page) {
        (PERSON_TOKEN, 1) => (1001..=1100)
            .map(|id| installation(id, &format!("org-{id}")))
            .collect(),
        (PERSON_TOKEN, 2) => vec![installation(42, "acme")],
        (STRANGER_TOKEN, 1) => vec![installation(7, "elsewhere")],
        (PERSON_TOKEN | STRANGER_TOKEN, _) => Vec::new(),
        _ => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "message": "Bad credentials" })),
            );
        }
    };
    (
        StatusCode::OK,
        Json(json!({ "total_count": 0, "installations": listed })),
    )
}

/// Installation tokens, for an App JWT that verifies, for installation 42 only.
async fn access_tokens(
    State(seen): State<Arc<Seen>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    if !valid_jwt(&bearer(&headers), THE_APP) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "message": "A JSON web token could not be decoded" })),
        );
    }
    seen.mints.lock().unwrap().push(id.clone());
    if id == "42" {
        (
            StatusCode::CREATED,
            Json(json!({ "token": INSTALLATION_TOKEN, "expires_at": "2030-01-01T00:00:00Z" })),
        )
    } else {
        (
            StatusCode::NOT_FOUND,
            Json(json!({ "message": "Not Found" })),
        )
    }
}

async fn github() -> (String, Arc<Seen>) {
    let seen = Arc::new(Seen::default());
    let app = Router::new()
        .route("/login/oauth/access_token", post(oauth))
        .route("/user/installations", get(installations))
        .route("/app/installations/{id}/access_tokens", post(access_tokens))
        .with_state(seen.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (base, seen)
}

fn app_with_key(key: &str) -> ProviderApp {
    ProviderApp {
        config: json!({ APP_ID: THE_APP, SLUG: "jian-test", CLIENT_ID: "Iv1.synthetic" }),
        secrets: BTreeMap::from([
            (
                CLIENT_SECRET.to_owned(),
                Secret::new("synthetic-github-secret"),
            ),
            (PRIVATE_KEY.to_owned(), Secret::new(key)),
            (WEBHOOK_SECRET.to_owned(), Secret::new(HOOK_SECRET)),
        ]),
    }
}

fn app() -> ProviderApp {
    app_with_key(KEY_PKCS1)
}

fn http() -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap()
}

/// The adapter on `base`, with the context to call it in.
struct Adapter {
    github: GithubRelay,
    http: reqwest::Client,
    app: ProviderApp,
}

impl Adapter {
    fn on(base: &str) -> Self {
        Self::with_key(base, KEY_PKCS1)
    }

    fn with_key(base: &str, key: &str) -> Self {
        let app = app_with_key(key);
        Self {
            github: GithubRelay::new(&app).unwrap().with_bases(base, base),
            http: http(),
            app,
        }
    }

    fn ctx(&self) -> ProviderCtx<'_> {
        ProviderCtx {
            http: &self.http,
            app: &self.app,
            public_origin: PUBLIC,
            now: 0,
        }
    }

    async fn exchange(&self, query: &[(&str, &str)]) -> Result<jian_relay::Exchange, RelayError> {
        let query: Vec<(String, String)> = query
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect();
        let ctx = self.ctx();
        self.github
            .exchange(
                &ctx,
                ExchangeRequest {
                    query: &query,
                    code_verifier: VERIFIER,
                    redirect_uri: REDIRECT,
                    params: None,
                },
            )
            .await
    }
}

#[test]
fn the_install_url_names_the_app_and_carries_the_state() {
    let adapter = Adapter {
        github: GithubRelay::new(&app()).unwrap(),
        http: http(),
        app: app(),
    };
    let url = adapter
        .github
        .authorize_url(
            &adapter.ctx(),
            &StartRequest {
                state: "signed.state",
                code_challenge: "unused-by-github",
                redirect_uri: REDIRECT,
                params: None,
            },
        )
        .unwrap();

    assert_eq!(
        url,
        "https://github.com/apps/jian-test/installations/new?state=signed.state"
    );
}

#[test]
fn an_app_the_relay_cannot_sign_or_name_is_refused_at_start() {
    let pem = "-----BEGIN RSA PRIVATE KEY-----\nc3ludGhldGljLW5vdC1hLWtleQ==\n-----END RSA PRIVATE KEY-----";
    let Err(error) = GithubRelay::new(&app_with_key(pem)) else {
        panic!("a key that cannot sign was accepted");
    };
    assert!(!error.to_string().contains("c3ludGhldGljLW5vdC1hLWtleQ"));

    let mut no_id = app();
    no_id.config[APP_ID] = json!("not-a-number");
    assert!(GithubRelay::new(&no_id).is_err());
    let mut no_secret = app();
    no_secret.secrets.remove(CLIENT_SECRET);
    assert!(GithubRelay::new(&no_secret).is_err());
    let mut no_hook_secret = app();
    no_hook_secret.secrets.remove(WEBHOOK_SECRET);
    assert!(GithubRelay::new(&no_hook_secret).is_err());
}

#[tokio::test]
async fn an_installation_listed_on_a_later_page_is_bound_and_the_persons_token_dropped() {
    let (base, seen) = github().await;
    let adapter = Adapter::on(&base);

    let exchange = adapter
        .exchange(&[
            ("installation_id", "42"),
            ("setup_action", "install"),
            ("code", "code-person"),
        ])
        .await
        .unwrap();

    assert_eq!(exchange.external.id, "42");
    assert_eq!(exchange.external.label.as_deref(), Some("acme"));
    assert_eq!(exchange.external.data["accountLogin"], "acme");
    assert!(
        exchange.tokens.is_none(),
        "the person's token left the relay"
    );
    let form = seen.forms.lock().unwrap()[0].clone();
    assert_eq!(form["redirect_uri"], REDIRECT);
    assert_eq!(
        *seen.pages.lock().unwrap(),
        [(PERSON_TOKEN.to_owned(), 1), (PERSON_TOKEN.to_owned(), 2)]
    );
}

#[tokio::test]
async fn a_refused_missing_or_malformed_install_proves_nothing() {
    let (base, seen) = github().await;
    let adapter = Adapter::on(&base);

    for query in [
        // Installed without the person's authorization.
        vec![("installation_id", "42"), ("setup_action", "install")],
        // A code GitHub does not know.
        vec![("installation_id", "42"), ("code", "code-forged")],
        // No installation, or one spelled two ways.
        vec![("code", "code-person")],
        vec![("installation_id", "042"), ("code", "code-person")],
        vec![("installation_id", "42abc"), ("code", "code-person")],
    ] {
        let outcome = adapter.exchange(&query).await;
        assert!(
            matches!(outcome, Err(RelayError::AccessNotProven)),
            "{query:?}: {outcome:?}"
        );
    }
    assert!(seen.pages.lock().unwrap().is_empty());
}

#[tokio::test]
async fn the_app_jwt_is_signed_with_either_key_format_and_names_the_app() {
    for key in [KEY_PKCS1, KEY_PKCS8] {
        let (base, seen) = github().await;
        let adapter = Adapter::with_key(&base, key);
        let ctx = adapter.ctx();
        // The scripted GitHub checks the RS256 signature, `iss` and the lifetime of the JWT.
        let minted = adapter.github.mint_access(&ctx, "42").await.unwrap();
        assert_eq!(minted.token, INSTALLATION_TOKEN);
        assert_eq!(*seen.mints.lock().unwrap(), ["42"]);
    }
}

#[tokio::test]
async fn a_token_github_will_not_give_is_a_failure_that_names_no_secret() {
    let (base, seen) = github().await;
    let adapter = Adapter::on(&base);
    let ctx = adapter.ctx();

    let refused = adapter.github.mint_access(&ctx, "99").await.unwrap_err();
    let malformed = adapter.github.mint_access(&ctx, "acme").await.unwrap_err();

    for error in [refused, malformed] {
        assert!(matches!(error, RelayError::Provider { .. }), "{error:?}");
        let text = error.to_string();
        assert!(!text.contains("ghs_") && !text.contains("eyJ"), "{text}");
    }
    assert_eq!(*seen.mints.lock().unwrap(), ["99"]);
}

/// The whole relay, with GitHub registered against the scripted one.
struct Relay {
    db: TestDb,
    store: RelayStore,
    base: String,
    http: reqwest::Client,
    key_id: KeyId,
    key: Secret,
    seen: Arc<Seen>,
}

impl Relay {
    async fn start() -> Self {
        let (github_base, seen) = github().await;
        let db = TestDb::start(SCRATCH).await;
        let store = RelayStore::connect(&db.url, 4).await.unwrap();
        store.migrate().await.unwrap();
        let (key_id, key) = store.issue_key("home", ORIGIN).await.unwrap();
        let app = app();
        let github = GithubRelay::new(&app)
            .unwrap()
            .with_bases(&github_base, &github_base);
        let config = RelayConfig {
            database_url: db.url.clone(),
            max_connections: 4,
            public_origin: PUBLIC.to_owned(),
            state_secret: Secret::new("synthetic-state-secret"),
            providers: Providers::new().with(
                ProviderId::try_from("github").unwrap(),
                Arc::new(github),
                app,
            ),
        };
        let http = http();
        let state = RelayState::new(config, store.clone(), http.clone(), Clock::system());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router(state)).await });
        Self {
            db,
            store,
            base,
            http,
            key_id,
            key,
            seen,
        }
    }

    async fn post(&self, key: &Secret, path: &str, body: Value) -> reqwest::Response {
        self.http
            .post(format!("{}{path}", self.base))
            .bearer_auth(key.expose())
            .json(&body)
            .send()
            .await
            .unwrap()
    }

    /// An install of `installation` for `tenant`, authorized with `code`, up to the exchange.
    async fn install(&self, tenant: &str, installation: &str, code: &str) -> reqwest::Response {
        let challenge = URL_SAFE_NO_PAD.encode(digest(&SHA256, VERIFIER.as_bytes()));
        let started: Value = self
            .post(
                &self.key,
                "/v1/connect/github/start",
                json!({
                    "tenant": tenant,
                    "accountRef": "acct-1",
                    "codeChallenge": challenge,
                    "returnTo": format!("{ORIGIN}/back"),
                }),
            )
            .await
            .json()
            .await
            .unwrap();
        let install = url::Url::parse(started["authorizeUrl"].as_str().unwrap()).unwrap();
        let state = install
            .query_pairs()
            .find(|(name, _)| name == "state")
            .unwrap()
            .1
            .into_owned();
        // What GitHub sends the browser back with.
        let mut callback = url::Url::parse(&format!("{}/v1/callback/github", self.base)).unwrap();
        callback
            .query_pairs_mut()
            .append_pair("installation_id", installation)
            .append_pair("setup_action", "install")
            .append_pair("code", code)
            .append_pair("state", &state);
        let landed = self.http.get(callback).send().await.unwrap();
        assert_eq!(landed.status(), StatusCode::SEE_OTHER);
        let back = url::Url::parse(landed.headers()["location"].to_str().unwrap()).unwrap();
        let handle = back
            .query_pairs()
            .find(|(name, _)| name == "handle")
            .unwrap()
            .1
            .into_owned();
        self.post(
            &self.key,
            "/v1/connect/github/exchange",
            json!({ "handle": handle, "codeVerifier": VERIFIER }),
        )
        .await
    }

    async fn access(&self, key: &Secret, tenant: &str, installation: &str) -> reqwest::Response {
        self.post(
            key,
            "/v1/token/github/access",
            json!({ "tenant": tenant, "externalId": installation }),
        )
        .await
    }

    async fn bindings(&self, key: &KeyId) -> Vec<(String, String)> {
        self.store
            .list_bindings(key)
            .await
            .unwrap()
            .into_iter()
            .map(|binding| (binding.tenant, binding.external_id))
            .collect()
    }

    /// A delivery of `event` posted to the relay's webhook route, signed with `secret`.
    async fn deliver(&self, event: &str, body: &Value, secret: &str) -> reqwest::Response {
        let body = serde_json::to_vec(body).unwrap();
        self.http
            .post(format!("{}/v1/webhook/github", self.base))
            .header("content-type", "application/json")
            .header("x-github-event", event)
            .header("x-github-delivery", "d-1")
            .header("x-hub-signature-256", sign(secret, &body))
            .body(body)
            .send()
            .await
            .unwrap()
    }

    /// `(tenant, kind, reason)` of every outbox row, oldest first.
    async fn outbox(&self) -> Vec<(String, String, Option<String>)> {
        let mut conn = PgConnection::connect(self.db.url.expose()).await.unwrap();
        let rows = sqlx::query_as(
            "SELECT tenant, kind, reason FROM relay.outbox ORDER BY created_at, tenant, kind",
        )
        .fetch_all(&mut conn)
        .await
        .unwrap();
        conn.close().await.unwrap();
        rows
    }

    /// Every row of every table in the `relay` schema, as text, whatever tables it has by now.
    async fn dump(&self) -> String {
        let mut conn = PgConnection::connect(self.db.url.expose()).await.unwrap();
        // `query_to_xml` reads each table the catalogue names, so a table a later migration adds
        // is in the dump too.
        let dump: Option<String> = sqlx::query_scalar(
            "SELECT string_agg(query_to_xml( \
             format('SELECT * FROM relay.%I', table_name::text), true, false, '')::text, ' ') \
             FROM information_schema.tables \
             WHERE table_schema = 'relay' AND table_type = 'BASE TABLE'",
        )
        .fetch_one(&mut conn)
        .await
        .unwrap();
        conn.close().await.unwrap();
        dump.unwrap_or_default()
    }
}

async fn refusal(response: reqwest::Response) -> (StatusCode, RefusalCode) {
    let status = response.status();
    let body: RelayRefusal = response.json().await.unwrap();
    (status, body.code)
}

#[tokio::test]
async fn an_installation_the_person_cannot_list_is_not_bound() {
    let relay = Relay::start().await;

    // The person edits the installation id in the URL to one they cannot see; a stranger, who
    // sees other installations, tries the person's.
    for (installation, code) in [("7", "code-person"), ("42", "code-stranger")] {
        let (status, refused) = refusal(relay.install("tenant-a", installation, code).await).await;
        assert_eq!(
            (status, refused),
            (StatusCode::FORBIDDEN, RefusalCode::AccessNotProven),
            "{installation} {code}"
        );
    }
    assert_eq!(relay.bindings(&relay.key_id).await, []);

    let bound = relay.install("tenant-a", "42", "code-person").await;
    assert_eq!(bound.status(), StatusCode::OK);
    let answer: Value = bound.json().await.unwrap();
    assert_eq!(answer["external"]["id"], "42");
    assert!(answer.get("tokens").is_none_or(Value::is_null), "{answer}");
    assert_eq!(
        relay.bindings(&relay.key_id).await,
        [("tenant-a".to_owned(), "42".to_owned())]
    );
}

#[tokio::test]
async fn a_token_is_minted_only_for_a_bound_installation() {
    let relay = Relay::start().await;
    assert_eq!(
        relay
            .install("tenant-a", "42", "code-person")
            .await
            .status(),
        StatusCode::OK
    );

    let minted = relay.access(&relay.key, "tenant-a", "42").await;
    assert_eq!(minted.status(), StatusCode::OK);
    let token: Value = minted.json().await.unwrap();
    assert_eq!(token["token"], INSTALLATION_TOKEN);
    assert_eq!(token["expiresAt"], 1_893_456_000);

    // An installation not bound, the bound one from another tenant or another key: refused
    // before GitHub is asked.
    let (_, stranger) = relay.store.issue_key("other", ORIGIN).await.unwrap();
    for (key, tenant, installation) in [
        (&relay.key, "tenant-a", "7"),
        (&relay.key, "tenant-b", "42"),
        (&stranger, "tenant-a", "42"),
    ] {
        let (status, code) = refusal(relay.access(key, tenant, installation).await).await;
        assert_eq!(
            (status, code),
            (StatusCode::NOT_FOUND, RefusalCode::NotBound),
            "{tenant} {installation}"
        );
    }
    // Only the bound one reached GitHub, with a JWT the App's key signed.
    assert_eq!(*relay.seen.mints.lock().unwrap(), ["42"]);
}

#[tokio::test]
async fn the_relay_stores_no_installation_token() {
    let relay = Relay::start().await;
    relay.install("tenant-a", "42", "code-person").await;
    let minted = relay.access(&relay.key, "tenant-a", "42").await;
    assert_eq!(minted.status(), StatusCode::OK);

    let dump = relay.dump().await;

    assert!(
        dump.contains("tenant-a"),
        "the dump read no binding: {dump}"
    );
    for secret in [
        INSTALLATION_TOKEN,
        PERSON_TOKEN,
        "code-person",
        "synthetic-github-secret",
        HOOK_SECRET,
        "BEGIN RSA PRIVATE KEY",
    ] {
        assert!(!dump.contains(secret), "{secret} is stored: {dump}");
    }
}

#[tokio::test]
async fn a_delivery_signed_with_another_secret_writes_nothing_and_answers_401() {
    let relay = Relay::start().await;
    relay.install("tenant-a", "42", "code-person").await;
    let push = json!({ "installation": { "id": 42 }, "ref": "refs/heads/main" });

    let forged = relay.deliver("push", &push, "not-the-secret").await;

    assert_eq!(forged.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(relay.outbox().await, []);
    let signed = relay.deliver("push", &push, HOOK_SECRET).await;
    assert_eq!(signed.status(), StatusCode::OK);
    assert_eq!(
        relay.outbox().await,
        [("tenant-a".to_owned(), "event".to_owned(), None)]
    );
}

#[tokio::test]
async fn a_deleted_installation_unbinds_instead_of_delivering() {
    let relay = Relay::start().await;
    relay.install("tenant-a", "42", "code-person").await;
    let deleted = json!({ "action": "deleted", "installation": { "id": 42 } });

    let answer = relay.deliver("installation", &deleted, HOOK_SECRET).await;

    assert_eq!(answer.status(), StatusCode::OK);
    assert_eq!(
        relay.outbox().await,
        [(
            "tenant-a".to_owned(),
            "unbound".to_owned(),
            Some("removed".to_owned())
        )]
    );
    assert_eq!(relay.bindings(&relay.key_id).await, []);
}
