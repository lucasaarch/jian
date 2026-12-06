//! A ChatGPT (Codex) account through the gateway: the sign-in's start and end, the refresh when
//! several calls find the token ended together, and a refresh token OpenAI refuses. OpenAI is a
//! fake server here; nothing leaves the machine.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_protocol::providers::{
    ModelCatalog, ProviderAccountSummary, ProvidersPage, SignInStarted,
};
use jian_store::SlotOptions;
use jian_testkit::TwoTenants;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::support::{Gateway, http_get, http_post, no_network};

const REFRESH_TOKEN: &str = "rt-WORKSPACE-A-SECRET";
const DEVICE_AUTH_ID: &str = "da-WORKSPACE-A-SECRET";

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

/// A token shaped like ChatGPT's, ending `seconds_left` from now (negative: already ended).
fn jwt(seconds_left: i64, tag: &str, account: &str) -> String {
    let claims = json!({
        "exp": unix_now().saturating_add_signed(seconds_left),
        "tag": tag,
        "https://api.openai.com/auth": { "chatgpt_account_id": account },
    });
    format!(
        "e30.{}.sig",
        URL_SAFE_NO_PAD.encode(claims.to_string().as_bytes())
    )
}

/// What the fake OpenAI does and has seen.
struct Openai {
    /// The access token a code's exchange gives: how long it lives.
    first_token_lives: AtomicI64,
    /// The ChatGPT account a code's exchange signs in.
    signs_in_as: Mutex<String>,
    /// Whether a refresh is refused.
    refuse_refresh: AtomicBool,
    refreshes: AtomicUsize,
    /// The `code_verifier` of the last exchange.
    verifier: Mutex<Option<String>>,
    /// The fake's own origin: the device flow's redirect is `{origin}/deviceauth/callback`.
    origin: Mutex<String>,
}

type Shared = Arc<Openai>;

async fn token(State(openai): State<Shared>, body: Bytes) -> Response {
    let form: Vec<(String, String)> = url::form_urlencoded::parse(&body).into_owned().collect();
    let field = |name: &str| {
        form.iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
    };
    match field("grant_type").as_deref() {
        Some("authorization_code") => {
            // Like OpenAI, a code only works with the redirect of the flow that made it.
            let expected = match field("code").as_deref() {
                Some("the-device-code") => {
                    format!("{}/deviceauth/callback", openai.origin.lock().unwrap())
                }
                _ => "http://localhost:1455/auth/callback".to_owned(),
            };
            if field("redirect_uri") != Some(expected) {
                return (StatusCode::BAD_REQUEST, "{\"error\":\"invalid_grant\"}").into_response();
            }
            *openai.verifier.lock().unwrap() = field("code_verifier");
            axum::Json(json!({
                "access_token": jwt(
                    openai.first_token_lives.load(Ordering::SeqCst),
                    "first",
                    &openai.signs_in_as.lock().unwrap(),
                ),
                "refresh_token": REFRESH_TOKEN,
            }))
            .into_response()
        }
        Some("refresh_token") => {
            openai.refreshes.fetch_add(1, Ordering::SeqCst);
            // A token request takes time; without the vault's lock every caller would make one.
            tokio::time::sleep(Duration::from_millis(150)).await;
            if openai.refuse_refresh.load(Ordering::SeqCst) {
                return (StatusCode::BAD_REQUEST, "{\"error\":\"invalid_grant\"}").into_response();
            }
            axum::Json(json!({ "access_token": jwt(3600, "refreshed", "acct-fake") }))
                .into_response()
        }
        _ => StatusCode::BAD_REQUEST.into_response(),
    }
}

async fn models(headers: HeaderMap) -> Response {
    if headers.get("chatgpt-account-id").is_none() {
        return axum::Json(json!({ "models": [] })).into_response();
    }
    axum::Json(json!({ "models": [
        { "slug": "gpt-6.2-astra", "display_name": "GPT-6.2 Astra", "priority": 1 },
        { "slug": "gpt-6-luna", "priority": 2 },
    ] }))
    .into_response()
}

async fn fake_openai(first_token_lives: i64) -> (String, Shared) {
    let openai = Arc::new(Openai {
        first_token_lives: AtomicI64::new(first_token_lives),
        signs_in_as: Mutex::new("acct-fake".to_owned()),
        refuse_refresh: AtomicBool::new(false),
        refreshes: AtomicUsize::new(0),
        verifier: Mutex::new(None),
        origin: Mutex::new(String::new()),
    });
    let app = Router::new()
        .route("/oauth/token", post(token))
        .route(
            "/api/accounts/deviceauth/usercode",
            post(async || {
                axum::Json(json!({
                    "user_code": "ABCD-EFGH",
                    "device_auth_id": DEVICE_AUTH_ID,
                    "interval": 3,
                }))
            }),
        )
        .route(
            "/api/accounts/deviceauth/token",
            post(async || {
                axum::Json(json!({ "authorization_code": "the-device-code", "code_verifier": "v" }))
            }),
        )
        .route("/models", get(models))
        .with_state(openai.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr: SocketAddr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let origin = format!("http://{addr}");
    openai.origin.lock().unwrap().clone_from(&origin);
    (origin, openai)
}

async fn gateway_for(fake: &str) -> (Gateway, TwoTenants) {
    let llm = jian_server::LlmAccess {
        sign_in_origin: fake.to_owned(),
        ..no_network()
    };
    let gateway = Gateway::start_with_llm(
        jian_server::Settings::default(),
        SlotOptions::default(),
        llm,
    )
    .await;
    let tenants = TwoTenants::seed(&gateway.db).await;
    (gateway, tenants)
}

fn query(url: &str, name: &str) -> String {
    url::Url::parse(url)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default()
}

async fn start_login(gateway: &Gateway, session: &str) -> SignInStarted {
    let (status, text) = http_post(
        gateway.addr,
        "/v1/providers/openai/sign-in/start",
        Some(session),
        &json!({}),
    )
    .await;
    assert_eq!(status, 200, "{text}");
    serde_json::from_str(&text).unwrap()
}

/// Signs in as `session` and returns the account and the status (201 new, 200 renewed).
async fn sign_in_again(
    gateway: &Gateway,
    session: &str,
    fake: &str,
) -> (u16, ProviderAccountSummary) {
    let started = start_login(gateway, session).await;
    let body = json!({ "state": started.state, "code": "the-code", "baseUrl": fake });
    let (status, text) = http_post(
        gateway.addr,
        "/v1/providers/openai/sign-in/complete",
        Some(session),
        &body,
    )
    .await;
    assert!(matches!(status, 200 | 201), "{text}");
    let account: ProviderAccountSummary = serde_json::from_str(&text).unwrap();
    // Only an account in use lists its models.
    let path = format!("/v1/providers/{}/activate", account.id);
    let (active, text) = http_post(gateway.addr, &path, Some(session), &json!({})).await;
    assert_eq!(active, 200, "{text}");
    (status, account)
}

/// Signs in as `session` and returns the new account.
async fn sign_in(gateway: &Gateway, session: &str, fake: &str) -> ProviderAccountSummary {
    let (status, account) = sign_in_again(gateway, session, fake).await;
    assert_eq!(status, 201);
    account
}

async fn listed(gateway: &Gateway, session: &str) -> Vec<ProviderAccountSummary> {
    let (status, text) = http_get(gateway.addr, "/v1/providers", Some(session)).await;
    assert_eq!(status, 200, "{text}");
    serde_json::from_str::<ProvidersPage>(&text).unwrap().items
}

async fn catalog(gateway: &Gateway, session: &str) -> ModelCatalog {
    let (status, text) = http_get(gateway.addr, "/v1/providers/models", Some(session)).await;
    assert_eq!(status, 200, "{text}");
    serde_json::from_str(&text).unwrap()
}

#[tokio::test]
async fn a_chatgpt_sign_in_belongs_to_the_workspace_that_started_it() {
    let (fake, openai) = fake_openai(3600).await;
    let (gateway, tenants) = gateway_for(&fake).await;
    let (a, b) = (&tenants.a, &tenants.b);
    let complete = |session: Option<&str>, body: Value| {
        let addr = gateway.addr;
        let session = session.map(str::to_owned);
        async move {
            http_post(
                addr,
                "/v1/providers/openai/sign-in/complete",
                session.as_deref(),
                &body,
            )
            .await
        }
    };

    // The owner only: a machine's token and a caller with no token get nothing.
    for token in [Some(a.machine_token.as_str()), None] {
        let (status, _) = http_post(
            gateway.addr,
            "/v1/providers/openai/sign-in/start",
            token,
            &json!({}),
        )
        .await;
        assert!(matches!(status, 401 | 403), "{status}");
        let (status, _) = complete(token, json!({ "state": "x", "code": "y" })).await;
        assert!(matches!(status, 401 | 403), "{status}");
    }

    // The page asks for a PKCE challenge, and the verifier never leaves the gateway.
    let started = start_login(&gateway, &a.session).await;
    assert_eq!(query(&started.authorize_url, "state"), started.state);
    assert_eq!(
        query(&started.authorize_url, "code_challenge_method"),
        "S256"
    );

    // B holds A's state and a good code, and gets the answer of a state that never was.
    let (status, theirs) = complete(
        Some(&b.session),
        json!({ "state": started.state, "code": "c" }),
    )
    .await;
    assert_eq!(status, 400, "{theirs}");
    let (status, never) =
        complete(Some(&b.session), json!({ "state": "nothing", "code": "c" })).await;
    assert_eq!(status, 400);
    assert_eq!(theirs, never);
    assert!(
        openai.verifier.lock().unwrap().is_none(),
        "B reached OpenAI"
    );

    // An address that belongs to another sign-in is refused, and the state is spent either way.
    let landed = "http://localhost:1455/auth/callback?code=c&state=another";
    let (status, _) = complete(
        Some(&a.session),
        json!({ "state": started.state, "code": landed }),
    )
    .await;
    assert_eq!(status, 400);
    let (status, _) = complete(
        Some(&a.session),
        json!({ "state": started.state, "code": "c" }),
    )
    .await;
    assert_eq!(status, 400);

    // A new sign-in finishes with the address the browser landed on, and OpenAI was asked with
    // the verifier whose hash the page carried.
    let started = start_login(&gateway, &a.session).await;
    let landed = format!(
        "http://localhost:1455/auth/callback?code=the-code&state={}",
        started.state
    );
    let body = json!({ "state": started.state, "code": landed, "baseUrl": fake });
    let (status, text) = complete(Some(&a.session), body).await;
    assert_eq!(status, 201, "{text}");
    assert!(
        !text.contains(REFRESH_TOKEN) && !text.contains("e30."),
        "{text}"
    );
    let made: ProviderAccountSummary = serde_json::from_str(&text).unwrap();
    assert_eq!(
        (made.provider.as_str(), made.mode.as_str()),
        ("openai", "subscription")
    );
    assert!(made.has_key && !made.active);
    let verifier = openai.verifier.lock().unwrap().clone().unwrap();
    assert_eq!(
        query(&started.authorize_url, "code_challenge"),
        URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
    );

    // One try per state.
    let (status, _) = complete(
        Some(&a.session),
        json!({ "state": started.state, "code": "the-code" }),
    )
    .await;
    assert_eq!(status, 400);

    // B sees nothing of the account and its models.
    let (status, text) = http_get(gateway.addr, "/v1/providers", Some(&b.session)).await;
    assert_eq!(status, 200);
    assert!(!text.contains(&made.id), "{text}");
    assert!(catalog(&gateway, &b.session).await.accounts.is_empty());
    gateway.stop().await;
}

#[tokio::test]
async fn a_chatgpt_device_sign_in_belongs_to_the_workspace_that_started_it() {
    let (fake, _openai) = fake_openai(3600).await;
    let (gateway, tenants) = gateway_for(&fake).await;
    for (other, owner) in tenants.crossings() {
        let start = "/v1/providers/openai/sign-in/device/start";
        // The owner only: a machine's token and a caller with no token get nothing.
        for token in [Some(owner.machine_token.as_str()), None] {
            let (status, _) = http_post(gateway.addr, start, token, &json!({})).await;
            assert!(matches!(status, 401 | 403), "{status}");
        }
        let admin = Some(owner.session.as_str());
        let (status, text) = http_post(gateway.addr, start, admin, &json!({})).await;
        assert_eq!(status, 200, "{text}");
        assert!(!text.contains(DEVICE_AUTH_ID), "{text}");
        let started: Value = serde_json::from_str(&text).unwrap();
        let path = format!(
            "/v1/providers/openai/sign-in/device/{}",
            started["loginId"].as_str().unwrap()
        );
        for token in [Some(owner.machine_token.as_str()), None] {
            let (status, _) = http_get(gateway.addr, &path, token).await;
            assert!(matches!(status, 401 | 403), "{status}");
        }

        // The other workspace holds the id, and gets the answer of a sign-in that never was:
        // while it waits, and after it is done.
        let theirs = Some(other.session.as_str());
        let never = http_get(
            gateway.addr,
            "/v1/providers/openai/sign-in/device/nothing",
            theirs,
        )
        .await;
        assert_eq!(never.0, 404);
        assert_eq!(http_get(gateway.addr, &path, theirs).await, never);
        let made = tokio::time::timeout(super::support::WAIT, async {
            loop {
                let (status, text) = http_get(gateway.addr, &path, admin).await;
                assert_eq!(status, 200, "{text}");
                assert!(
                    !text.contains(REFRESH_TOKEN) && !text.contains("e30."),
                    "{text}"
                );
                let state: Value = serde_json::from_str(&text).unwrap();
                match state["status"].as_str().unwrap() {
                    "pending" => tokio::time::sleep(Duration::from_secs(1)).await,
                    "connected" => break state["account"]["id"].as_str().unwrap().to_owned(),
                    other => panic!("the sign-in is {other}: {text}"),
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(http_get(gateway.addr, &path, theirs).await, never);

        let holds = async |session: &str| {
            let accounts = listed(&gateway, session).await;
            accounts.iter().any(|account| account.id == made)
        };
        assert!(holds(&owner.session).await);
        assert!(!holds(&other.session).await);
    }
    gateway.stop().await;
}

#[tokio::test]
async fn calls_that_find_the_token_ended_together_make_one_refresh() {
    // The first token is already over: the first call to the account must renew it.
    let (fake, openai) = fake_openai(-60).await;
    let (gateway, tenants) = gateway_for(&fake).await;
    let a = &tenants.a;
    let account = sign_in(&gateway, &a.session, &fake).await;

    let (one, two, three, four) = tokio::join!(
        catalog(&gateway, &a.session),
        catalog(&gateway, &a.session),
        catalog(&gateway, &a.session),
        catalog(&gateway, &a.session),
    );
    for seen in [one, two, three, four] {
        assert_eq!(seen.accounts.len(), 1);
        let listed = &seen.accounts[0];
        assert_eq!(listed.account_id, account.id);
        assert!(listed.error.is_none(), "{:?}", listed.error);
        let ids: Vec<&str> = listed.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["gpt-6.2-astra", "gpt-6-luna"]);
    }
    assert_eq!(openai.refreshes.load(Ordering::SeqCst), 1);
    gateway.stop().await;
}

#[tokio::test]
async fn a_refused_refresh_token_asks_for_a_new_sign_in_and_is_not_asked_again() {
    let (fake, openai) = fake_openai(-60).await;
    openai.refuse_refresh.store(true, Ordering::SeqCst);
    let (gateway, tenants) = gateway_for(&fake).await;
    let a = &tenants.a;
    sign_in(&gateway, &a.session, &fake).await;

    // The error says what to do and shows no token; a second call does not ask OpenAI again.
    for _ in 0..2 {
        let (status, text) = http_get(gateway.addr, "/v1/providers/models", Some(&a.session)).await;
        assert_eq!(status, 200, "{text}");
        assert!(
            !text.contains(REFRESH_TOKEN) && !text.contains("e30."),
            "{text}"
        );
        let seen: ModelCatalog = serde_json::from_str(&text).unwrap();
        let error = seen.accounts[0].error.clone().unwrap();
        assert!(error.contains("sign in again"), "{error}");
        assert!(seen.accounts[0].models.is_empty());
    }
    assert_eq!(openai.refreshes.load(Ordering::SeqCst), 1);
    gateway.stop().await;
}

#[tokio::test]
async fn signing_in_again_as_the_same_chatgpt_account_renews_it() {
    // The first sign-in's token is over and its refresh is refused: the account needs a login.
    let (fake, openai) = fake_openai(-60).await;
    openai.refuse_refresh.store(true, Ordering::SeqCst);
    let (gateway, tenants) = gateway_for(&fake).await;
    let a = &tenants.a;
    let first = sign_in(&gateway, &a.session, &fake).await;
    assert!(!first.needs_login);
    catalog(&gateway, &a.session).await;
    let before = listed(&gateway, &a.session).await;
    assert!(before[0].needs_login, "the refused refresh is not shown");
    assert_eq!(openai.refreshes.load(Ordering::SeqCst), 1);

    // The same ChatGPT account again, now with a token that lives: one account, renewed.
    openai.first_token_lives.store(3600, Ordering::SeqCst);
    let (status, again) = sign_in_again(&gateway, &a.session, &fake).await;
    assert_eq!((status, again.id.as_str()), (200, first.id.as_str()));
    assert!(!again.needs_login);
    let after = listed(&gateway, &a.session).await;
    assert_eq!(after.len(), 1);
    assert!(!after[0].needs_login);
    // The new tokens are the ones in use: the models come with no further refresh.
    let seen = catalog(&gateway, &a.session).await;
    assert!(seen.accounts[0].error.is_none(), "{:?}", seen.accounts[0]);
    assert_eq!(openai.refreshes.load(Ordering::SeqCst), 1);

    // Another ChatGPT account is another account.
    *openai.signs_in_as.lock().unwrap() = "acct-other".to_owned();
    let (status, other) = sign_in_again(&gateway, &a.session, &fake).await;
    assert_eq!(status, 201);
    assert_ne!(other.id, first.id);
    assert_eq!(listed(&gateway, &a.session).await.len(), 2);

    // And never across workspaces: B signing in as A's account gets its own.
    *openai.signs_in_as.lock().unwrap() = "acct-fake".to_owned();
    let (status, theirs) = sign_in_again(&gateway, &tenants.b.session, &fake).await;
    assert_eq!(status, 201);
    assert_ne!(theirs.id, first.id);
    assert_eq!(listed(&gateway, &a.session).await.len(), 2);
    gateway.stop().await;
}
