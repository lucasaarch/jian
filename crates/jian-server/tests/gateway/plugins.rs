//! Workspace plugins through the gateway: GitHub connects with a token GitHub itself vouches for,
//! is shared by every agent, never shows the token again, goes away with its disconnect, and
//! belongs to one workspace only.
//!
//! The fake GitHub listens on loopback, which the Cloud must not reach, so these run in the other
//! editions.
#![cfg(not(feature = "multi-tenant"))]

use axum::Json;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::get;
use serde_json::{Value, json};

use super::accounts::{open_settings, start};
use super::github::call;

const TOKEN: &str = "ghp_synthetic-plugin-token";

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

#[tokio::test]
async fn github_connects_for_the_workspace_with_a_token_it_vouches_for_and_never_shows_it() {
    let (gateway, tenants) = start(open_settings()).await;
    let token = tenants.a.admin_session.as_str();
    let base = serve().await;

    // The catalog names the plugin and its tools, for any member.
    let catalog = call(&gateway, "GET", "/v1/plugins", token, None).await;
    assert_eq!(catalog.0, 200, "{}", catalog.1);
    assert_eq!(catalog.1["items"][0]["id"], "github");
    assert!(
        catalog.1["items"][0]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == "get_pull")
    );

    // A token GitHub refuses is told why and not kept.
    let refused = call(
        &gateway,
        "POST",
        "/v1/plugins/github",
        token,
        Some(json!({ "token": "ghp_wrong", "apiBase": base })),
    )
    .await;
    assert_eq!(refused.0, 400, "{}", refused.1);
    let none = call(&gateway, "GET", "/v1/connector-accounts", token, None).await;
    assert!(none.1["items"].as_array().unwrap().is_empty());

    // The right one is kept for every agent, named after its owner on GitHub.
    let made = call(
        &gateway,
        "POST",
        "/v1/plugins/github",
        token,
        Some(json!({ "token": TOKEN, "apiBase": base })),
    )
    .await;
    assert_eq!(made.0, 201, "{}", made.1);
    assert_eq!(made.1["plugin"], "github");
    assert_eq!(made.1["name"], "octo-fixture");
    assert_eq!(made.1["scope"]["type"], "shared");

    // The same user twice is a conflict, and the token is nowhere in what comes back.
    let again = call(
        &gateway,
        "POST",
        "/v1/plugins/github",
        token,
        Some(json!({ "token": TOKEN, "apiBase": base })),
    )
    .await;
    assert_eq!(again.0, 409, "{}", again.1);
    let listed = call(&gateway, "GET", "/v1/connector-accounts", token, None).await;
    let everything = format!("{made:?}{again:?}{listed:?}");
    assert!(!everything.contains(TOKEN), "token in {everything}");

    // Another workspace sees nothing, cannot disconnect it, and may connect the same user.
    let other = tenants.b.admin_session.as_str();
    let id = made.1["id"].as_str().unwrap();
    let path = format!("/v1/connector-accounts/{id}");
    let theirs = call(&gateway, "GET", "/v1/connector-accounts", other, None).await;
    assert!(theirs.1["items"].as_array().unwrap().is_empty());
    assert_eq!(call(&gateway, "DELETE", &path, other, None).await.0, 404);
    let mine = call(
        &gateway,
        "POST",
        "/v1/plugins/github",
        other,
        Some(json!({ "token": TOKEN, "apiBase": base })),
    )
    .await;
    assert_eq!(mine.0, 201, "{}", mine.1);

    // Disconnecting removes it for its own workspace only.
    assert_eq!(call(&gateway, "DELETE", &path, token, None).await.0, 204);
    let after: Value = call(&gateway, "GET", "/v1/connector-accounts", token, None)
        .await
        .1;
    assert!(after["items"].as_array().unwrap().is_empty());
    let kept = call(&gateway, "GET", "/v1/connector-accounts", other, None).await;
    assert_eq!(kept.1["items"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn only_an_admin_connects_github_and_a_second_connection_is_told_so() {
    let (gateway, tenants) = start(open_settings()).await;
    let admin = tenants.a.admin_session.as_str();
    let member = tenants.a.member_session.as_str();
    let base = serve().await;
    let body = json!({ "token": TOKEN, "apiBase": base });

    // A member cannot give every agent a token, and nothing is kept.
    let refused = call(
        &gateway,
        "POST",
        "/v1/plugins/github",
        member,
        Some(body.clone()),
    )
    .await;
    assert_eq!(refused.0, 403, "{}", refused.1);
    let none = call(&gateway, "GET", "/v1/connector-accounts", admin, None).await;
    assert!(none.1["items"].as_array().unwrap().is_empty());

    let made = call(
        &gateway,
        "POST",
        "/v1/plugins/github",
        admin,
        Some(body.clone()),
    )
    .await;
    assert_eq!(made.0, 201, "{}", made.1);

    // Connecting again says why, in words.
    let again = call(&gateway, "POST", "/v1/plugins/github", admin, Some(body)).await;
    assert_eq!(again.0, 409, "{}", again.1);
    assert!(
        again.1["message"]
            .as_str()
            .unwrap()
            .contains("already connected as octo-fixture"),
        "{}",
        again.1
    );

    // A member who did not make it cannot disconnect it either.
    let path = format!("/v1/connector-accounts/{}", made.1["id"].as_str().unwrap());
    assert_eq!(call(&gateway, "DELETE", &path, member, None).await.0, 403);
}
