//! Each edition's routes reflect the capabilities it includes, rather than a single public-URL
//! switch. `local-process` and `multi-tenant` are shown in their owning tests.

use jian_server::ROUTES;
#[cfg(not(feature = "public-artifacts"))]
use serde_json::{Value, json};

use super::support::http_get;
use super::support::start;
#[cfg(not(feature = "public-artifacts"))]
use super::support::{http_post, http_request};

const CAPABILITY_ROUTES: &[(&str, bool)] = &[
    ("GET / (self-hosted web panel)", cfg!(feature = "web-panel")),
    (
        "GET /assets/{*path} (self-hosted web panel)",
        cfg!(feature = "web-panel"),
    ),
    (
        "/v1/artifacts/{id}/password",
        cfg!(feature = "public-artifacts"),
    ),
    (
        "/v1/artifacts/{id}/link",
        cfg!(feature = "public-artifacts"),
    ),
    ("/v1/public/artifacts/", cfg!(feature = "public-artifacts")),
    ("/v1/agents/{id}/channels", cfg!(feature = "channels")),
    ("/v1/public/channels/", cfg!(feature = "channel-webhooks")),
    (
        "/v1/public/channel-events/",
        cfg!(feature = "channel-webhooks"),
    ),
    ("/v1/public/channel-callback/", cfg!(feature = "channels")),
    ("/v1/channels/{id}/connect", cfg!(feature = "channels")),
    ("/v1/machines/connect", cfg!(feature = "machines")),
    (
        "/v1/threads/{id}/agents/{agent_id}/machine",
        cfg!(feature = "machines"),
    ),
];

#[cfg(feature = "web-panel")]
#[tokio::test]
async fn self_hosted_panel_serves_assets_and_keeps_api_misses_as_404s() {
    let (gateway, _tenants) = start(jian_server::Settings::default()).await;
    let (status, html) = http_get(gateway.addr, "/", None).await;
    assert_eq!(status, 200, "{html}");
    assert!(html.contains("Jian"), "{html}");

    // The theme script comes first and is no module; the application is the module.
    let script_path = html
        .split("type=\"module\"")
        .nth(1)
        .expect("the panel has a module script")
        .split("src=\"")
        .nth(1)
        .and_then(|source| source.split('\"').next())
        .expect("the panel has a script asset");
    let (status, script) = http_get(gateway.addr, script_path, None).await;
    assert_eq!(status, 200, "{script}");
    assert!(script.contains("A little intelligence."), "{script}");

    // A hashed file never changes; one copied as it is (the theme script) is asked for again.
    for (path, expected) in [
        (script_path, "public, max-age=31536000, immutable"),
        ("/assets/theme-init.js", "no-cache"),
    ] {
        let answer = reqwest::get(format!("http://{}{path}", gateway.addr))
            .await
            .unwrap();
        assert_eq!(
            answer.headers()[reqwest::header::CACHE_CONTROL],
            expected,
            "{path}"
        );
    }

    let (status, route) = http_get(gateway.addr, "/agents/example", None).await;
    assert_eq!(status, 200, "{route}");
    assert!(route.contains("Jian"), "{route}");

    let (status, missing_api) = http_get(gateway.addr, "/v1/not-a-route", None).await;
    assert_eq!(status, 404, "{missing_api}");
    assert!(
        !missing_api.contains("A little intelligence."),
        "{missing_api}"
    );
    gateway.stop().await;
}

#[cfg(not(feature = "web-panel"))]
#[tokio::test]
async fn panel_is_not_served_by_editions_without_web_panel() {
    let (gateway, _tenants) = start(jian_server::Settings::default()).await;
    let (status, body) = http_get(gateway.addr, "/", None).await;
    assert_eq!(status, 404, "{body}");
    gateway.stop().await;
}

#[tokio::test]
async fn routes_are_present_only_with_their_capabilities() {
    for (part, enabled) in CAPABILITY_ROUTES {
        assert_eq!(
            ROUTES.iter().any(|route| route.contains(part)),
            *enabled,
            "{part}"
        );
    }
    let (gateway, _tenants) = start(jian_server::Settings::default()).await;
    // A public artifact route exists only with its capability.
    let (status, body) = http_get(gateway.addr, "/v1/public/artifacts/nothing", None).await;
    assert_eq!(status, 404, "{body}");
    assert_eq!(
        body.contains("not_found"),
        cfg!(feature = "public-artifacts"),
        "{body}"
    );
    gateway.stop().await;
}

#[tokio::test]
async fn the_packaged_app_origin_is_allowed_by_cors_in_every_edition() {
    let (gateway, _tenants) = start(jian_server::Settings::default()).await;
    let client = reqwest::Client::new();
    let url = format!("http://{}/health", gateway.addr);

    let allowed = client
        .get(&url)
        .header(reqwest::header::ORIGIN, "tauri://localhost")
        .send()
        .await
        .unwrap();
    assert_eq!(
        allowed
            .headers()
            .get(reqwest::header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .unwrap(),
        "tauri://localhost"
    );

    let preflight = client
        .request(reqwest::Method::OPTIONS, &url)
        .header(reqwest::header::ORIGIN, "http://tauri.localhost")
        .header(reqwest::header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
        .header(
            reqwest::header::ACCESS_CONTROL_REQUEST_HEADERS,
            "content-type",
        )
        .header("access-control-request-private-network", "true")
        .send()
        .await
        .unwrap();
    assert!(preflight.status().is_success());
    assert_eq!(
        preflight
            .headers()
            .get("access-control-allow-private-network")
            .unwrap(),
        "true"
    );
    // The panel does not ask again before each request.
    assert_eq!(
        preflight
            .headers()
            .get(reqwest::header::ACCESS_CONTROL_MAX_AGE)
            .unwrap(),
        "600"
    );

    // A known origin still needs a token, and sees the refusal rather than a network failure.
    let api = client
        .get(format!("http://{}/v1/me", gateway.addr))
        .header(reqwest::header::ORIGIN, "tauri://localhost")
        .send()
        .await
        .unwrap();
    assert_eq!(api.status(), reqwest::StatusCode::UNAUTHORIZED);
    assert_eq!(
        api.headers()
            .get(reqwest::header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .unwrap(),
        "tauri://localhost"
    );

    let rejected = client
        .get(&url)
        .header(reqwest::header::ORIGIN, "https://untrusted.example")
        .send()
        .await
        .unwrap();
    assert!(
        rejected
            .headers()
            .get(reqwest::header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none()
    );
    gateway.stop().await;
}

/// Without the capability nothing about machines is there to be asked for, not even by the owner.
#[cfg(not(feature = "machines"))]
#[tokio::test]
async fn a_gateway_without_machines_lists_makes_and_connects_none() {
    use jian_protocol::client::{ClientRequest, ErrorCode};

    let gateway = super::support::Gateway::start(jian_server::Settings::default()).await;
    let (owner, ctx) = gateway
        .tenant(&format!("alone{}", jian_testkit::unique()))
        .await;
    let mut client = super::support::Client::open(gateway.addr, &owner).await;
    let id = || "mch_any".into();
    for request in [
        ClientRequest::ListMachines {
            cursor: None,
            limit: None,
        },
        ClientRequest::IssueMachine { name: "box".into() },
        ClientRequest::RotateMachine { id: id() },
        ClientRequest::RevokeMachine { id: id() },
    ] {
        let refused = client.call(request).await.unwrap_err();
        assert_eq!(refused.code, ErrorCode::NotFound);
    }
    let page = gateway.db.list_machines(&ctx, None, 10).await.unwrap();
    assert!(page.items.is_empty());
    // A token from before, as from an imported install, opens nothing.
    let (_, token) = gateway.db.issue_machine(&ctx, "box").await.unwrap();
    let path = jian_protocol::machine::CONNECT_PATH;
    let dialled = super::support::dial(gateway.addr, path, Some(token.expose())).await;
    assert_eq!(dialled.err(), Some(404));
    gateway.stop().await;
}

/// Being on this computer, or on the desktop app's origin, opens nothing: there is no owner
/// without a token in any edition.
#[tokio::test]
async fn a_loopback_caller_without_a_token_is_refused() {
    let (gateway, _tenants) = start(jian_server::Settings::default()).await;
    let client = reqwest::Client::new();
    let port = gateway.addr.port();
    for host in ["127.0.0.1", "localhost", "[::1]"] {
        for origin in [None, Some("tauri://localhost")] {
            let request = client
                .get(format!("http://{}/v1/providers", gateway.addr))
                .header(reqwest::header::HOST, format!("{host}:{port}"));
            let request = match origin {
                Some(origin) => request.header(reqwest::header::ORIGIN, origin),
                None => request,
            };
            let status = request.send().await.unwrap().status();
            assert_eq!(
                status,
                reqwest::StatusCode::UNAUTHORIZED,
                "{host} {origin:?}"
            );
        }
    }
    let socket = client
        .get(format!("http://{}/v1/ws", gateway.addr))
        .header("connection", "upgrade")
        .header("upgrade", "websocket")
        .header("sec-websocket-version", "13")
        .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
        .send()
        .await
        .unwrap();
    assert_eq!(socket.status(), reqwest::StatusCode::UNAUTHORIZED);
    let (status, body) = http_get(gateway.addr, "/v1/me", None).await;
    assert_eq!(status, 401, "{body}");
    gateway.stop().await;
}

#[cfg(not(feature = "public-artifacts"))]
#[tokio::test]
async fn without_public_artifacts_an_artifact_cannot_be_shared_by_an_external_link() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let session = tenants.a.session.as_str();
    let (status, body) = http_post(
        gateway.addr,
        "/v1/artifacts",
        Some(session),
        &json!({ "kind": "markdown", "title": "Plan", "content": "# Plan" }),
    )
    .await;
    assert_eq!(status, 201, "{body}");
    let made: Value = serde_json::from_str(&body).unwrap();
    let id = made["artifact"]["id"].as_str().unwrap().to_owned();

    let path = format!("/v1/artifacts/{id}/share");
    let external = json!({ "visibility": "external" }).to_string();
    let (status, body) =
        http_request(gateway.addr, "PUT", &path, Some(session), Some(&external)).await;
    assert_eq!(status, 400, "{body}");
    // What is still allowed is, and it has no link to give.
    let owner = json!({ "visibility": "owner" }).to_string();
    let (status, body) =
        http_request(gateway.addr, "PUT", &path, Some(session), Some(&owner)).await;
    assert_eq!(status, 200, "{body}");
    let shared: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(shared["visibility"], "owner");
    assert!(shared["url"].is_null(), "{body}");
    gateway.stop().await;
}
