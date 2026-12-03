//! The GitHub plugin through the generic connect routes: a token GitHub itself vouches for is kept
//! for every agent, never shown again, goes away with its disconnect, and belongs to one tenant.
//!
//! The fake GitHub listens on loopback, which the Cloud must not reach.
#![cfg(not(feature = "cloud"))]

use std::time::Duration;

use axum::Json;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::get;
use serde_json::{Value, json};

use super::support::{Gateway, http_request, start_with_registry};

const TOKEN: &str = "ghp_synthetic-plugin-token";

async fn call(
    gateway: &Gateway,
    method: &str,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> (u16, Value) {
    gateway.clock.advance(Duration::from_secs(1));
    let text = body.map(|b| b.to_string());
    let (status, answer) =
        http_request(gateway.addr, method, path, Some(token), text.as_deref()).await;
    (status, serde_json::from_str(&answer).unwrap_or(Value::Null))
}

/// `/user` knows one token and answers 401 to any other.
async fn serve() -> String {
    let app = axum::Router::new().route(
        "/user",
        get(|headers: HeaderMap| async move {
            let bearer = headers
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default()
                .to_owned();
            if bearer == format!("Bearer {TOKEN}") {
                (StatusCode::OK, Json(json!({ "login": "octo-fixture" })))
            } else {
                (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({ "message": "Bad credentials" })),
                )
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    base
}

/// Both calls of the connect flow: a plugin that signs in on no page of its own has nothing to
/// wait for between them.
async fn connect(gateway: &Gateway, token: &str, settings: Value) -> (u16, Value) {
    let started = call(
        gateway,
        "POST",
        "/v1/plugins/github/connect",
        token,
        Some(
            json!({ "name": "GitHub", "returnTo": "http://localhost:3000/", "settings": settings }),
        ),
    )
    .await;
    if started.0 != 200 && started.0 != 201 {
        return started;
    }
    let account_ref = started.1["accountRef"].as_str().unwrap();
    call(
        gateway,
        "POST",
        "/v1/plugins/github/connect/finish",
        token,
        Some(json!({ "accountRef": account_ref })),
    )
    .await
}

#[tokio::test]
async fn github_connects_for_the_tenant_with_a_token_it_vouches_for_and_never_shows_it() {
    let (gateway, tenants) = start_with_registry(
        jian_server::Settings {
            public_url: Some(jian_server::PublicUrl::parse("http://localhost:3000").unwrap()),
            ..jian_server::Settings::default()
        },
        jian_server_bin::plugins::builtin_plugins(),
    )
    .await;
    let token = tenants.a.session.as_str();
    let base = serve().await;

    // The catalog names the plugin, what it asks to connect, and its tools.
    let catalog = call(&gateway, "GET", "/v1/plugins", token, None).await;
    assert_eq!(catalog.0, 200, "{}", catalog.1);
    let github = catalog.1["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|plugin| plugin["id"] == "github")
        .unwrap();
    assert!(
        github["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "get_pull")
    );
    assert!(!github["connectFields"].as_array().unwrap().is_empty());

    // A token GitHub refuses is told why and not kept.
    let refused = connect(
        &gateway,
        token,
        json!({ "token": "ghp_wrong", "apiBase": base }),
    )
    .await;
    assert_eq!(refused.0, 400, "{}", refused.1);
    let none = call(&gateway, "GET", "/v1/connector-accounts", token, None).await;
    assert!(none.1["items"].as_array().unwrap().is_empty());

    // The right one is kept for every agent, named after its owner on GitHub.
    let made = connect(&gateway, token, json!({ "token": TOKEN, "apiBase": base })).await;
    assert!(matches!(made.0, 200 | 201), "{}", made.1);
    assert_eq!(made.1["plugin"], "github");
    assert_eq!(made.1["name"], "octo-fixture");
    assert_eq!(made.1["scope"]["type"], "shared");

    // The token is nowhere in what comes back.
    let listed = call(&gateway, "GET", "/v1/connector-accounts", token, None).await;
    assert!(!format!("{made:?}{listed:?}").contains(TOKEN));

    // Another tenant sees nothing, cannot disconnect it, and may connect the same user.
    let other = tenants.b.session.as_str();
    let id = made.1["id"].as_str().unwrap();
    let path = format!("/v1/connector-accounts/{id}");
    let theirs = call(&gateway, "GET", "/v1/connector-accounts", other, None).await;
    assert!(theirs.1["items"].as_array().unwrap().is_empty());
    assert_eq!(call(&gateway, "DELETE", &path, other, None).await.0, 404);
    let mine = connect(&gateway, other, json!({ "token": TOKEN, "apiBase": base })).await;
    assert!(matches!(mine.0, 200 | 201), "{}", mine.1);

    // Disconnecting removes it for its own tenant only.
    assert_eq!(call(&gateway, "DELETE", &path, token, None).await.0, 204);
    let after = call(&gateway, "GET", "/v1/connector-accounts", token, None).await;
    assert!(after.1["items"].as_array().unwrap().is_empty());
    let kept = call(&gateway, "GET", "/v1/connector-accounts", other, None).await;
    assert_eq!(kept.1["items"].as_array().unwrap().len(), 1);
}
