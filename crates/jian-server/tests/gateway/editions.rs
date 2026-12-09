//! Each edition's routes reflect the capabilities it includes, rather than a single public-URL
//! switch. `local-process` is shown in its own tests.

use jian_server::ROUTES;

use super::support::http_get;
use super::support::start;

const CAPABILITY_ROUTES: &[(&str, bool)] = &[
    ("/v1/artifacts/{id}/password", true),
    ("/v1/artifacts/{id}/link", true),
    ("/v1/public/artifacts/", true),
    ("/v1/agents/{id}/channels", true),
    ("/v1/public/channels/", true),
    ("/v1/public/channel-events/", true),
    ("/v1/public/channel-callback/", true),
    ("/v1/channels/{id}/connect", true),
    ("/v1/machines/connect", true),
    ("/v1/threads/{id}/agents/{agent_id}/machine", true),
];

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
    let (status, body) = http_get(gateway.addr, "/v1/public/artifacts/nothing", None).await;
    assert_eq!(status, 404, "{body}");
    assert!(body.contains("not_found"), "{body}");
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
    // The desktop webview does not ask again before each request.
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
