//! Each edition's routes reflect the capabilities it includes, rather than a single public-URL
//! switch. `local-process` and `multi-tenant` are shown in their owning tests.

use jian_server::ROUTES;
#[cfg(any(
    feature = "local",
    not(feature = "public-artifacts"),
    all(feature = "multi-user", not(feature = "email-invitations"))
))]
use serde_json::Value;
use serde_json::json;

use super::accounts::{open_settings, start};
#[cfg(not(feature = "public-artifacts"))]
use super::support::http_request;
use super::support::{http_get, http_post};

const CAPABILITY_ROUTES: &[(&str, bool)] = &[
    ("GET / (self-hosted web panel)", cfg!(feature = "web-panel")),
    (
        "GET /assets/{*path} (self-hosted web panel)",
        cfg!(feature = "web-panel"),
    ),
    ("/v1/auth/magic-link", cfg!(feature = "email-login")),
    (
        "/v1/invites/{id}/resend",
        cfg!(feature = "email-invitations"),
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
    ("/v1/auth/github/start", cfg!(feature = "github-login")),
    ("/v1/github/apps/manifest", cfg!(feature = "github-app")),
    (
        "/v1/public/linear/webhook/",
        cfg!(feature = "linear-webhooks"),
    ),
    ("/v1/agents/{id}/channels", cfg!(feature = "channels")),
    ("/v1/public/channels/", cfg!(feature = "channel-webhooks")),
    (
        "/v1/public/slack/events",
        cfg!(feature = "slack-events-api"),
    ),
    ("/v1/members", cfg!(feature = "multi-user")),
    ("/v1/mcp-servers/{id}/login", cfg!(feature = "mcp-http")),
];

#[cfg(feature = "web-panel")]
#[tokio::test]
async fn self_hosted_panel_serves_assets_and_keeps_api_misses_as_404s() {
    let (gateway, _tenants) = start(open_settings()).await;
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
    let (gateway, _tenants) = start(open_settings()).await;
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
    let (gateway, _tenants) = start(open_settings()).await;
    // A public artifact route exists only with its capability.
    let (status, body) = http_get(gateway.addr, "/v1/public/artifacts/nothing", None).await;
    assert_eq!(status, 404, "{body}");
    assert_eq!(
        body.contains("not_found"),
        cfg!(feature = "public-artifacts"),
        "{body}"
    );
    let (status, body) = http_post(
        gateway.addr,
        "/v1/auth/magic-link",
        None,
        &json!({ "email": "nobody@example.test" }),
    )
    .await;
    assert_eq!(status, 404, "{body}");
    gateway.stop().await;
}

#[tokio::test]
async fn desktop_webview_cors_is_limited_to_known_origins() {
    let (gateway, _tenants) = start(open_settings()).await;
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

/// On the desktop nobody signs in, and whoever shows no token is the owner. A machine shows its
/// own, and is that machine and no more: not let in as the owner, and not refused for being one.
#[cfg(feature = "local")]
#[tokio::test]
async fn a_machine_connects_to_the_local_gateway_with_its_own_token_and_is_not_its_owner() {
    use jian_store::{MachineId, TenantId};

    let owner = "jo_test-local-owner-token-with-enough-entropy-123456";
    let tenant = TenantId::parse("localmachine").unwrap();
    let gateway = super::support::Gateway::start_with_local_owner(tenant.as_str(), owner).await;
    let ctx = gateway.db.tenant(tenant).await.unwrap();
    let (machine, token) = gateway.db.issue_machine(&ctx, "laptop").await.unwrap();
    let token = token.expose();

    let worker = super::support::RealWorker::start(&gateway.url(), token);
    let id = MachineId::new(machine.id);
    let until = std::time::Instant::now() + super::support::WAIT;
    while !gateway.state.hub.is_online(ctx.id(), &id) {
        assert!(std::time::Instant::now() < until, "it never connected");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    worker.stop().await;

    let me = http_get(gateway.addr, "/v1/me", Some(token)).await;
    assert_eq!(me.0, 200, "{}", me.1);
    let me: Value = serde_json::from_str(&me.1).unwrap();
    assert_eq!(me["kind"], "machine");
    let providers = http_get(gateway.addr, "/v1/providers", Some(token)).await;
    assert_eq!(providers.0, 403, "{}", providers.1);
    for wrong in ["made-up", "jrm_made-up"] {
        assert_eq!(
            http_get(gateway.addr, "/v1/me", Some(wrong)).await.0,
            401,
            "{wrong}"
        );
    }
    // With none, and with the owner's, it is the owner.
    for token in [None, Some(owner)] {
        let (status, me) = http_get(gateway.addr, "/v1/me", token).await;
        assert_eq!(status, 200, "{me}");
        let me: Value = serde_json::from_str(&me).unwrap();
        assert_eq!(me["kind"], "owner");
    }
    // A machine's token does not make another name this computer's.
    let status = reqwest::Client::new()
        .get(format!("http://{}/v1/me", gateway.addr))
        .header(reqwest::header::HOST, "evil.example")
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
        .status();
    assert_eq!(status, reqwest::StatusCode::UNAUTHORIZED);
    gateway.stop().await;
}

#[cfg(feature = "local")]
#[tokio::test]
async fn local_api_uses_internal_owner_without_a_bearer_token() {
    let token = "jo_test-local-owner-token-with-enough-entropy-123456";
    let gateway = super::support::Gateway::start_with_local_owner("local", token).await;
    let client = reqwest::Client::new();
    let providers_url = format!("http://{}/v1/providers", gateway.addr);

    let allowed_origin = client
        .get(&providers_url)
        .header(reqwest::header::ORIGIN, "tauri://localhost")
        .send()
        .await
        .unwrap();
    assert_eq!(allowed_origin.status(), reqwest::StatusCode::OK);

    let rejected_origin = client
        .post(format!("http://{}/v1/agents", gateway.addr))
        .header(reqwest::header::ORIGIN, "https://untrusted.example")
        .json(&json!({ "name": "Mira", "instructions": "Keep the agent private." }))
        .send()
        .await
        .unwrap();
    assert_eq!(rejected_origin.status(), reqwest::StatusCode::FORBIDDEN);

    let (status, body) = http_get(gateway.addr, "/v1/providers", None).await;
    assert_eq!(status, 200, "{body}");

    // A page whose name was pointed at this computer is not its owner, whatever token it makes up:
    // it is asked under that name, and without an origin.
    let port = gateway.addr.port();
    let asked = async |host: String, bearer: Option<&str>| {
        let request = client
            .get(&providers_url)
            .header(reqwest::header::HOST, host);
        let request = match bearer {
            Some(bearer) => request.bearer_auth(bearer),
            None => request,
        };
        request.send().await.unwrap().status().as_u16()
    };
    for ours in ["127.0.0.1", "localhost", "LOCALHOST", "[::1]", "127.8.8.8"] {
        assert_eq!(asked(format!("{ours}:{port}"), None).await, 200, "{ours}");
        assert_eq!(asked(ours.to_owned(), None).await, 200, "{ours}");
    }
    for theirs in [
        "evil.example",
        "localhost.evil.example",
        "127.0.0.1.evil.example",
        "evil.localhost",
        "0.0.0.0",
        "192.168.0.2",
        "[::2]",
        "127.0.0.1@evil.example",
    ] {
        for bearer in [None, Some("made-up")] {
            let status = asked(format!("{theirs}:{port}"), bearer).await;
            assert!(matches!(status, 400 | 401), "{theirs}: {status}");
        }
    }
    let socket = client
        .get(format!("http://{}/v1/ws", gateway.addr))
        .header(reqwest::header::HOST, "evil.example")
        .header("connection", "upgrade")
        .header("upgrade", "websocket")
        .header("sec-websocket-version", "13")
        .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
        .send()
        .await
        .unwrap();
    assert_eq!(socket.status(), reqwest::StatusCode::UNAUTHORIZED);

    let agents_url = format!("http://{}/v1/agents", gateway.addr);
    let empty_agents = client
        .get(&agents_url)
        .header(reqwest::header::ORIGIN, "tauri://localhost")
        .send()
        .await
        .unwrap();
    assert_eq!(empty_agents.status(), reqwest::StatusCode::OK);
    let empty_agents: Value = empty_agents.json().await.unwrap();
    assert_eq!(empty_agents["items"].as_array().unwrap().len(), 0);

    let created_agent = client
        .post(&agents_url)
        .header(reqwest::header::ORIGIN, "tauri://localhost")
        .json(&json!({ "name": "Mira", "instructions": "Help with useful next steps." }))
        .send()
        .await
        .unwrap();
    assert!(
        matches!(
            created_agent.status(),
            reqwest::StatusCode::OK | reqwest::StatusCode::CREATED
        ),
        "{}",
        created_agent.status()
    );
    let created_agent: Value = created_agent.json().await.unwrap();
    assert_eq!(created_agent["name"], "Mira");

    let listed_agents = client
        .get(&agents_url)
        .header(reqwest::header::ORIGIN, "tauri://localhost")
        .send()
        .await
        .unwrap();
    assert_eq!(listed_agents.status(), reqwest::StatusCode::OK);
    let agents: Value = listed_agents.json().await.unwrap();
    assert_eq!(agents["items"][0]["name"], "Mira");

    // Who it says the caller writes as is who what they write is by, and so who may change it.
    let root = format!("http://{}/v1", gateway.addr);
    let ask = async |request: reqwest::RequestBuilder| {
        let response = request.send().await.unwrap();
        assert!(response.status().is_success(), "{}", response.status());
        response.json::<Value>().await.unwrap()
    };
    let me = ask(client.get(format!("{root}/me"))).await;
    assert_eq!(me["accountId"], Value::Null);
    let said = json!({ "parts": [{ "type": "text", "text": "hi" }] });
    let agent = json!({ "name": "Pear" });
    let agent = ask(client.post(format!("{root}/agents")).json(&agent)).await;
    let thread = json!({ "kind": "dm", "agents": [agent["id"]] });
    let thread = ask(client.post(format!("{root}/threads")).json(&thread)).await;
    let messages = format!("{root}/threads/{}/messages", thread["id"].as_str().unwrap());
    let posted = ask(client.post(&messages).json(&said)).await;
    assert_eq!(posted["author"]["id"], me["actsAs"]);
    let own = format!("{messages}/{}", posted["id"].as_str().unwrap());
    assert_ne!(
        ask(client.patch(&own).json(&said)).await["editedAt"],
        Value::Null
    );
    assert_eq!(ask(client.delete(&own)).await["deleted"], true);
    gateway.stop().await;
}

#[cfg(not(feature = "public-artifacts"))]
#[tokio::test]
async fn without_public_artifacts_an_artifact_cannot_be_shared_by_an_external_link() {
    let (gateway, tenants) = start(open_settings()).await;
    let session = tenants.a.admin_session.as_str();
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

    let path = format!("/v1/artifacts/{id}/visibility");
    let external = json!({ "visibility": "external" }).to_string();
    let (status, body) =
        http_request(gateway.addr, "PUT", &path, Some(session), Some(&external)).await;
    assert_eq!(status, 400, "{body}");
    // What is still allowed is, and it has no link to give.
    let workspace = json!({ "visibility": "workspace" }).to_string();
    let (status, body) =
        http_request(gateway.addr, "PUT", &path, Some(session), Some(&workspace)).await;
    assert_eq!(status, 200, "{body}");
    let shared: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(shared["visibility"], "workspace");
    assert!(shared["url"].is_null(), "{body}");
    gateway.stop().await;
}

#[cfg(all(feature = "multi-user", not(feature = "email-invitations")))]
#[tokio::test]
async fn without_email_invitations_an_invitation_is_a_token_to_copy() {
    let (gateway, tenants) = start(open_settings()).await;
    let session = tenants.a.admin_session.as_str();
    let invite = async |send: Value| {
        let mut body = json!({ "email": "new@example.test", "role": "member" });
        if !send.is_null() {
            body["send"] = send;
        }
        http_post(gateway.addr, "/v1/invites", Some(session), &body).await
    };
    let (status, body) = invite(json!(true)).await;
    assert_eq!(status, 409, "{body}");
    assert!(body.contains("public_url_missing"), "{body}");

    let (status, body) = invite(Value::Null).await;
    assert_eq!(status, 201, "{body}");
    let made: Value = serde_json::from_str(&body).unwrap();
    assert!(
        made["token"].as_str().is_some_and(|t| !t.is_empty()),
        "{body}"
    );
    assert!(made["link"].is_null(), "{body}");
    gateway.stop().await;
}
