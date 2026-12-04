use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get as route_get, post};
use axum::{Json, Router};
use keyring::Entry;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;
use url::Url;

use super::{
    Attempt, Kind, Session, Store, WAIT, challenge, random_url_safe, refresh_gateway,
    revoke_refresh_token, sign_in,
};
use crate::session::SERVICE;

fn mock_store() -> Store {
    let credential = keyring::mock::default_credential_builder()
        .build(None, SERVICE, "panel")
        .unwrap();
    Store::with(Some(Entry::new_with_credential(credential)))
}

fn cloud_session() -> Session {
    Session {
        kind: Kind::Cloud,
        gateway_url: "https://gateway.old.example.test".to_owned(),
        token: "js_synthetic".to_owned(),
        expires_at: Some("2027-01-01T00:00:00Z".to_owned()),
        refresh_token: None,
    }
}

/// What the browser does: one `GET`, and the whole answer.
async fn get(addr: SocketAddr, target: &str) -> std::io::Result<String> {
    let mut stream = TcpStream::connect(addr).await?;
    stream
        .write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
        .await?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await?;
    Ok(answer)
}

fn query_of(url: &str, name: &str) -> String {
    Url::parse(url)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == name)
        .unwrap()
        .1
        .into_owned()
}

#[test]
fn the_challenge_is_the_s256_of_the_verifier() {
    // RFC 7636, appendix B.
    assert_eq!(
        challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
}

#[test]
fn the_verifier_is_43_base64url_chars() {
    let verifier = random_url_safe().unwrap();
    assert_eq!(verifier.len(), 43);
    assert!(
        verifier
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    );
    assert_ne!(verifier, random_url_safe().unwrap());
}

#[tokio::test]
async fn the_listener_binds_loopback_only() {
    let attempt = Attempt::start().await.unwrap();
    let addr = attempt.local_addr().unwrap();
    assert_eq!(addr.ip().to_string(), "127.0.0.1");
    assert_ne!(addr.port(), 0);
}

#[tokio::test]
async fn a_callback_with_another_state_is_refused_and_ends_the_attempt() {
    let attempt = Attempt::start().await.unwrap();
    let addr = attempt.local_addr().unwrap();
    let waiting = tokio::spawn(async move {
        attempt
            .wait(WAIT, &CancellationToken::new())
            .await
            .map(|_| ())
    });
    let answer = get(addr, "/callback?code=abc&state=not-ours")
        .await
        .unwrap();
    assert!(answer.starts_with("HTTP/1.1 400"), "{answer}");
    assert!(waiting.await.unwrap().is_err());
    assert!(
        get(addr, "/callback?code=abc&state=not-ours")
            .await
            .is_err()
    );
}

#[tokio::test]
async fn a_second_callback_is_not_answered() {
    let attempt = Attempt::start().await.unwrap();
    let addr = attempt.local_addr().unwrap();
    let url = attempt.connect_url("https://cloud.example.test").unwrap();
    let state = query_of(url.as_str(), "state");
    let waiting = tokio::spawn(async move { attempt.wait(WAIT, &CancellationToken::new()).await });
    let first = get(addr, &format!("/callback?code=the-code&state={state}"))
        .await
        .unwrap();
    assert!(first.starts_with("HTTP/1.1 200"), "{first}");
    assert_eq!(waiting.await.unwrap().ok().unwrap().code, "the-code");
    assert!(
        get(addr, &format!("/callback?code=other&state={state}"))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn another_path_does_not_end_the_attempt() {
    let attempt = Attempt::start().await.unwrap();
    let addr = attempt.local_addr().unwrap();
    let url = attempt.connect_url("https://cloud.example.test").unwrap();
    let state = query_of(url.as_str(), "state");
    let waiting = tokio::spawn(async move { attempt.wait(WAIT, &CancellationToken::new()).await });
    let icon = get(addr, "/favicon.ico").await.unwrap();
    assert!(icon.starts_with("HTTP/1.1 404"), "{icon}");
    get(addr, &format!("/callback?code=c&state={state}"))
        .await
        .unwrap();
    assert!(waiting.await.unwrap().is_ok());
}

#[tokio::test(start_paused = true)]
async fn no_callback_within_ten_minutes_ends_the_attempt() {
    let attempt = Attempt::start().await.unwrap();
    let started = tokio::time::Instant::now();
    let ended = attempt.wait(WAIT, &CancellationToken::new()).await;
    assert!(ended.is_err());
    assert!(started.elapsed() >= WAIT);
}

#[tokio::test]
async fn cancelling_ends_the_attempt() {
    let attempt = Attempt::start().await.unwrap();
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(attempt.wait(WAIT, &cancel).await.is_err());
}

/// A Cloud whose `/api/connect/token` answers `status` with `body` and keeps what it was sent.
async fn fake_cloud(status: StatusCode, body: Value) -> (String, Arc<Mutex<Vec<Value>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new()
        .route(
            "/api/connect/token",
            post(
                move |State((seen, status, body)): State<(Arc<Mutex<Vec<Value>>>, _, Value)>,
                      Json(sent): Json<Value>| async move {
                    seen.lock().unwrap().push(sent);
                    (status, Json(body))
                },
            ),
        )
        .with_state((seen.clone(), status, body));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (url, seen)
}

/// A Cloud gateway lookup that records the bearer token it receives.
async fn fake_gateway_cloud(status: StatusCode, body: Value) -> (String, Arc<Mutex<Vec<String>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let app =
        Router::new()
            .route(
                "/api/connect/gateway",
                route_get(
                    move |headers: HeaderMap,
                          State((seen, status, body)): State<(
                        Arc<Mutex<Vec<String>>>,
                        _,
                        Value,
                    )>| async move {
                        seen.lock().unwrap().push(
                            headers
                                .get("authorization")
                                .and_then(|value| value.to_str().ok())
                                .unwrap_or_default()
                                .to_owned(),
                        );
                        (status, Json(body))
                    },
                ),
            )
            .with_state((seen.clone(), status, body));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (url, seen)
}

/// A Cloud revocation endpoint that records refresh credentials sent by explicit sign-out.
async fn fake_revoke_cloud() -> (String, Arc<Mutex<Vec<Value>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new()
        .route(
            "/api/connect/revoke",
            post(
                move |State(seen): State<Arc<Mutex<Vec<Value>>>>, Json(sent): Json<Value>| async move {
                    seen.lock().unwrap().push(sent);
                    StatusCode::OK
                },
            ),
        )
        .with_state(seen.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (url, seen)
}

/// The browser: opens the URL it is given, and the Cloud sends it straight back with a code.
fn browser(opened: Arc<Mutex<Option<Url>>>) -> impl FnOnce(&str) -> Result<(), String> {
    move |url| {
        let url = Url::parse(url).unwrap();
        let redirect = Url::parse(&query_of(url.as_str(), "redirect_uri")).unwrap();
        let state = query_of(url.as_str(), "state");
        *opened.lock().unwrap() = Some(url);
        let addr = SocketAddr::from(([127, 0, 0, 1], redirect.port().unwrap()));
        let target = format!("{}?code=the-code&state={state}", redirect.path());
        tokio::spawn(async move {
            let _ = get(addr, &target).await;
        });
        Ok(())
    }
}

#[tokio::test]
async fn an_invalid_grant_answer_stores_nothing() {
    let (cloud, _) = fake_cloud(StatusCode::BAD_REQUEST, json!({ "error": "invalid_grant" })).await;
    let store = mock_store();
    let opened = Arc::new(Mutex::new(None));
    let failed = sign_in(&store, &cloud, browser(opened), &CancellationToken::new()).await;
    assert!(failed.is_err());
    assert!(store.current().is_none());
}

#[tokio::test]
async fn a_good_answer_stores_the_gateway_url_and_the_session() {
    let (cloud, seen) = fake_cloud(
        StatusCode::OK,
        json!({
            "token": "js_synthetic",
            "expiresAt": "2027-01-01T00:00:00Z",
            "gatewayUrl": "https://gateway.example.test/",
            "refreshToken": "jrf_synthetic",
        }),
    )
    .await;
    let store = mock_store();
    let opened = Arc::new(Mutex::new(None));
    let session = sign_in(
        &store,
        &cloud,
        browser(opened.clone()),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(session.kind, Kind::Cloud);
    assert_eq!(session.gateway_url, "https://gateway.example.test");
    assert_eq!(store.current().unwrap().token, "js_synthetic");
    assert_eq!(
        store.current().unwrap().refresh_token.as_deref(),
        Some("jrf_synthetic")
    );
    assert_eq!(
        store.current().unwrap().expires_at.as_deref(),
        Some("2027-01-01T00:00:00Z")
    );

    // What the Cloud was asked proves the verifier behind the challenge the browser carried.
    let opened = opened.lock().unwrap().clone().unwrap();
    assert_eq!(opened.path(), "/connect");
    assert_eq!(query_of(opened.as_str(), "code_challenge_method"), "S256");
    let sent = seen.lock().unwrap()[0].clone();
    assert_eq!(sent["code"], "the-code");
    assert_eq!(
        challenge(sent["code_verifier"].as_str().unwrap()),
        query_of(opened.as_str(), "code_challenge")
    );
    assert_eq!(
        sent["redirect_uri"],
        query_of(opened.as_str(), "redirect_uri")
    );
}

#[tokio::test]
async fn a_gateway_in_clear_over_the_internet_is_not_kept() {
    let (cloud, _) = fake_cloud(
        StatusCode::OK,
        json!({ "token": "js_synthetic", "expiresAt": null, "gatewayUrl": "http://gateway.example.test" }),
    )
    .await;
    let store = mock_store();
    let opened = Arc::new(Mutex::new(None));
    assert!(
        sign_in(&store, &cloud, browser(opened), &CancellationToken::new())
            .await
            .is_err()
    );
    assert!(store.current().is_none());
}

#[tokio::test]
async fn a_cloud_session_follows_a_new_gateway_without_losing_its_token() {
    let (cloud, seen) = fake_gateway_cloud(
        StatusCode::OK,
        json!({ "gatewayUrl": "http://127.0.0.1:4411" }),
    )
    .await;
    let store = mock_store();
    let original = cloud_session();
    store.set(&original);

    let updated = refresh_gateway(&store, &cloud).await.unwrap();

    assert_eq!(updated.gateway_url, "http://127.0.0.1:4411");
    assert_eq!(updated.token, original.token);
    assert_eq!(store.current(), Some(updated));
    assert_eq!(seen.lock().unwrap().as_slice(), ["Bearer js_synthetic"]);
}

#[tokio::test]
async fn a_cloud_refusal_clears_the_session() {
    let (cloud, _) =
        fake_gateway_cloud(StatusCode::UNAUTHORIZED, json!({ "error": "unauthorized" })).await;
    let store = mock_store();
    store.set(&cloud_session());

    assert!(refresh_gateway(&store, &cloud).await.is_none());
    assert!(store.current().is_none());
}

#[tokio::test]
async fn a_temporary_cloud_failure_keeps_the_session() {
    let (cloud, _) = fake_gateway_cloud(StatusCode::SERVICE_UNAVAILABLE, json!({})).await;
    let store = mock_store();
    let original = cloud_session();
    store.set(&original);

    assert_eq!(
        refresh_gateway(&store, &cloud).await,
        Some(original.clone())
    );
    assert_eq!(store.current(), Some(original));
}

#[tokio::test]
async fn an_own_session_never_asks_the_cloud() {
    let store = mock_store();
    let own = Session {
        kind: Kind::Own,
        gateway_url: "http://127.0.0.1:4410".to_owned(),
        token: "jo_synthetic".to_owned(),
        expires_at: None,
        refresh_token: None,
    };
    store.set(&own);

    assert_eq!(
        refresh_gateway(&store, "not a URL").await,
        Some(own.clone())
    );
    assert_eq!(store.current(), Some(own));
}

#[tokio::test]
async fn explicit_sign_out_revokes_the_cloud_refresh_credential() {
    let (cloud, seen) = fake_revoke_cloud().await;
    let store = mock_store();
    let mut session = cloud_session();
    session.refresh_token = Some("jrf_synthetic".to_owned());
    store.set(&session);

    revoke_refresh_token(&store, &cloud).await.unwrap();

    assert_eq!(
        seen.lock().unwrap().as_slice(),
        [json!({ "token": "jrf_synthetic" })]
    );
}

#[tokio::test]
async fn explicit_sign_out_never_asks_the_cloud_for_an_own_session() {
    let store = mock_store();
    store.set(&Session {
        kind: Kind::Own,
        gateway_url: "http://127.0.0.1:4410".to_owned(),
        token: "jo_synthetic".to_owned(),
        expires_at: None,
        refresh_token: None,
    });

    revoke_refresh_token(&store, "not a URL").await.unwrap();
}
