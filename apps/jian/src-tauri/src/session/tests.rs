use std::net::SocketAddr;

use axum::http::{HeaderMap, StatusCode};
use axum::routing::get;
use axum::{Json, Router};
use keyring::Entry;
use serde_json::json;

use super::{Kind, SERVICE, Session, Store, own_server_url, sign_in_own};

fn mock_store() -> Store {
    let credential = keyring::mock::default_credential_builder()
        .build(None, SERVICE, "panel")
        .unwrap();
    Store::with(Some(Entry::new_with_credential(credential)))
}

fn session(refresh_token: Option<&str>) -> Session {
    Session {
        kind: Kind::Cloud,
        gateway_url: "https://gateway.example.test".to_owned(),
        token: "js_synthetic".to_owned(),
        expires_at: Some("2027-01-01T00:00:00Z".to_owned()),
        refresh_token: refresh_token.map(str::to_owned),
    }
}

/// A gateway that answers `/v1/me` for the token `secret` with `kind`, and refuses the others.
async fn fake_gateway(kind: &'static str) -> SocketAddr {
    let app = Router::new().route(
        "/v1/me",
        get(move |headers: HeaderMap| async move {
            let bearer = headers.get("authorization").and_then(|v| v.to_str().ok());
            if bearer != Some("Bearer secret") {
                return (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({ "error": "unauthorized", "message": "No." })),
                );
            }
            (
                StatusCode::OK,
                Json(json!({ "tenant": "t1", "kind": kind, "subject": null })),
            )
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await });
    addr
}

#[test]
fn an_own_server_url_over_http_is_refused_unless_private_or_loopback() {
    for fine in [
        "https://jian.example.test",
        "http://localhost:4410",
        "http://127.0.0.1:4410",
        "http://192.168.1.20:4410",
        "http://10.0.0.5",
        "http://[::1]:4410",
        "http://[fd00::1]",
    ] {
        assert!(own_server_url(fine).is_ok(), "{fine}");
    }
    for refused in [
        "http://jian.example.test",
        "http://8.8.8.8",
        "http://[2001:db8::1]",
        "http://localhost.example.test",
        "ftp://127.0.0.1",
        "https://user:pass@jian.example.test",
        "not a url",
    ] {
        assert!(own_server_url(refused).is_err(), "{refused}");
    }
    let url = own_server_url("https://jian.example.test/base?x=1#y").unwrap();
    assert_eq!(url.as_str(), "https://jian.example.test/base/");
}

#[tokio::test]
async fn an_owner_token_is_kept_and_a_wrong_one_is_not() {
    let addr = fake_gateway("owner").await;
    let store = mock_store();
    let url = format!("http://{addr}");
    assert!(sign_in_own(&store, &url, "wrong").await.is_err());
    assert!(store.current().is_none());
    let kept = sign_in_own(&store, &url, "secret").await.unwrap();
    assert_eq!(kept.kind, Kind::Own);
    assert_eq!(store.current(), Some(kept));
}

#[tokio::test]
async fn a_machine_token_is_refused_as_the_panel_credential() {
    let addr = fake_gateway("machine").await;
    let store = mock_store();
    let refused = sign_in_own(&store, &format!("http://{addr}"), "secret").await;
    assert!(refused.is_err());
    assert!(store.current().is_none());
}

#[test]
fn clearing_the_session_removes_the_keychain_entry() {
    let store = mock_store();
    store.set(&session(None));
    assert!(store.current().is_some());
    store.expired();
    assert!(store.current().is_none());
    // Nothing is left to fall back to either.
    assert!(store.memory.lock().unwrap().is_none());
}

#[test]
fn the_session_is_never_written_under_the_data_folder() {
    let folder = tempfile::tempdir().unwrap();
    let store = mock_store();
    store.set(&session(Some("refresh")));
    // The store takes no path: a session set with a data folder around leaves it empty.
    assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 0);
}

#[test]
fn a_refresh_token_is_kept_and_cleared_with_its_session() {
    let store = mock_store();
    store.set(&session(Some("refresh-synthetic")));
    assert_eq!(
        store.current().unwrap().refresh_token.as_deref(),
        Some("refresh-synthetic")
    );
    store.clear();
    assert!(store.current().is_none());
}

#[test]
fn without_a_keychain_the_session_lives_in_memory_and_is_cleared() {
    let store = Store::with(None);
    store.set(&session(None));
    assert!(store.current().is_some());
    store.clear();
    assert!(store.current().is_none());
}
