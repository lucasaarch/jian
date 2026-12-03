use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use keyring::Entry;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;
use url::Url;

use super::{Attempt, Kind, Store, WAIT, challenge, random_url_safe, sign_in};
use crate::session::SERVICE;

fn mock_store() -> Store {
    let credential = keyring::mock::default_credential_builder()
        .build(None, SERVICE, "panel")
        .unwrap();
    Store::with(Some(Entry::new_with_credential(credential)))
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
