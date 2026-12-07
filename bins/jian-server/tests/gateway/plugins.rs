//! The GitHub plugin through the generic connect routes and the public callback, against a fake
//! Jian relay: the person is sent to install the App, the browser comes back to the gateway with
//! the relay's handle, and the account the gateway makes holds no key, belongs to one tenant, and
//! is unbound at the relay when it is disconnected.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use jian_server::{Plugins, PublicUrl, RelayClient, RelayConfig, Settings};
use jian_store::secrets::Secret;
use serde_json::{Value, json};

use super::support::{Gateway, http_bytes, http_request};

const PUBLIC: &str = "http://localhost:3000";
const INSTALL: &str = "https://github.example/apps/jian/installations/new?state=signed";
/// The one handle the fake relay takes.
const HANDLE: &str = "h-synthetic-1";

/// What the fake relay was asked: each call's path and body.
type Asked = Arc<Mutex<Vec<(String, Value)>>>;

/// A relay that knows one GitHub installation, `678` on `acme`, and records every call.
async fn fake_relay() -> (String, Asked) {
    let asked = Asked::default();
    let app = axum::Router::new()
        .route("/v1/connect/github/{call}", post(relay_call))
        .with_state(asked.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (base, asked)
}

async fn relay_call(
    State(asked): State<Asked>,
    Path(call): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    asked.lock().unwrap().push((call.clone(), body.clone()));
    match call.as_str() {
        "start" => Json(json!({ "authorizeUrl": INSTALL })).into_response(),
        "exchange" if body["handle"] == HANDLE => Json(json!({
            "external": {
                "id": "678",
                "label": "acme",
                "data": { "accountType": "Organization" },
            },
        }))
        .into_response(),
        "exchange" => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "code": "handle_expired", "message": "the handle expired" })),
        )
            .into_response(),
        "unbind" => StatusCode::NO_CONTENT.into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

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

/// What the relay was asked to `call`, in order.
fn asked_to(asked: &Asked, call: &str) -> Vec<Value> {
    asked
        .lock()
        .unwrap()
        .iter()
        .filter(|(name, _)| name == call)
        .map(|(_, body)| body.clone())
        .collect()
}

#[tokio::test]
async fn github_connects_in_the_browser_through_the_relay_and_unbinds_when_removed() {
    let (relay, asked) = fake_relay().await;
    let config = RelayConfig::new(&relay, Secret::new("jrk_synthetic.key")).unwrap();
    let plugins = Plugins::new(jian_server_bin::plugins::builtin_plugins())
        .with_relay(RelayClient::new(Arc::new(config)));
    let settings = Settings {
        public_url: Some(PublicUrl::parse(PUBLIC).unwrap()),
        ..Settings::default()
    };
    let gateway = Gateway::start_with_plugin_set(settings, plugins).await;
    let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
    let token = tenants.a.session.as_str();

    // The catalog says GitHub connects in the browser, with nothing to fill in.
    let catalog = call(&gateway, "GET", "/v1/plugins", token, None).await;
    assert_eq!(catalog.0, 200, "{}", catalog.1);
    let github = catalog.1["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|plugin| plugin["id"] == "github")
        .unwrap()
        .clone();
    assert_eq!(github["connectMode"], "browser");
    assert!(github["connectFields"].as_array().unwrap().is_empty());

    // Start: the person is sent to install the App, and the relay is told to send the browser
    // back to this tenant's callback for this attempt.
    let started = call(
        &gateway,
        "POST",
        "/v1/plugins/github/connect",
        token,
        Some(json!({ "name": "GitHub", "returnTo": format!("{PUBLIC}/settings") })),
    )
    .await;
    assert_eq!(started.0, 200, "{}", started.1);
    assert_eq!(started.1["openUrl"], INSTALL);
    let account_ref = started.1["accountRef"].as_str().unwrap();
    let callback = format!(
        "/v1/public/plugin-callback/github/{}/{account_ref}",
        tenants.a.id
    );
    let start = asked_to(&asked, "start");
    assert_eq!(start[0]["returnTo"], format!("{PUBLIC}{callback}"));
    assert_eq!(start[0]["tenant"], tenants.a.id.as_str());

    // The browser comes back with the relay's handle: the gateway finishes by itself.
    let land = |path: String| {
        let gateway = &gateway;
        async move {
            let (status, _, body) = http_bytes(gateway.addr, "GET", &path, "", None).await;
            (status, String::from_utf8(body).unwrap())
        }
    };
    let (status, page) = land(format!("{callback}?handle={HANDLE}")).await;
    assert_eq!(status, 200, "{page}");
    assert!(page.contains("GitHub is connected. You can close this tab and go back to Jian."));
    let (status, _) = land(format!("{callback}?handle={HANDLE}")).await;
    assert_eq!(status, 404);

    // One account, for every agent, named after the installation's owner, and no key anywhere.
    let listed = call(&gateway, "GET", "/v1/connector-accounts", token, None).await;
    let items = listed.1["items"].as_array().unwrap().clone();
    assert_eq!(items.len(), 1, "{}", listed.1);
    assert_eq!(items[0]["plugin"], "github");
    assert_eq!(items[0]["name"], "acme");
    assert_eq!(items[0]["state"], "active");
    assert_eq!(items[0]["scope"]["type"], "shared");
    let id = items[0]["id"].as_str().unwrap().to_owned();
    let stored = gateway
        .db
        .connector_account(&tenants.a.ctx, &jian_store::ConnectorAccountId::new(&id))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(stored.config["externalId"], "678");
    let vault = gateway
        .db
        .connector_account_secret(&tenants.a.ctx, &stored.id)
        .await
        .unwrap()
        .unwrap();
    assert!(!vault.expose().contains("privateKey"));

    // Another tenant sees nothing and cannot disconnect it.
    let other = tenants.b.session.as_str();
    let path = format!("/v1/connector-accounts/{id}");
    let theirs = call(&gateway, "GET", "/v1/connector-accounts", other, None).await;
    assert!(theirs.1["items"].as_array().unwrap().is_empty());
    assert_eq!(call(&gateway, "DELETE", &path, other, None).await.0, 404);
    assert!(asked_to(&asked, "unbind").is_empty());

    // Disconnecting removes it and drops its binding at the relay.
    assert_eq!(call(&gateway, "DELETE", &path, token, None).await.0, 204);
    let after = call(&gateway, "GET", "/v1/connector-accounts", token, None).await;
    assert!(after.1["items"].as_array().unwrap().is_empty());
    assert_eq!(
        asked_to(&asked, "unbind"),
        [json!({ "tenant": tenants.a.id.as_str(), "externalId": "678" })]
    );
    gateway.stop().await;
}

#[tokio::test]
async fn a_handle_the_relay_refuses_makes_no_account_and_says_why() {
    let (relay, _) = fake_relay().await;
    let config = RelayConfig::new(&relay, Secret::new("jrk_synthetic.key")).unwrap();
    let plugins = Plugins::new(jian_server_bin::plugins::builtin_plugins())
        .with_relay(RelayClient::new(Arc::new(config)));
    let settings = Settings {
        public_url: Some(PublicUrl::parse(PUBLIC).unwrap()),
        ..Settings::default()
    };
    let gateway = Gateway::start_with_plugin_set(settings, plugins).await;
    let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
    let token = tenants.a.session.as_str();
    let started = call(
        &gateway,
        "POST",
        "/v1/plugins/github/connect",
        token,
        Some(json!({ "name": "GitHub", "returnTo": format!("{PUBLIC}/settings") })),
    )
    .await;
    let account_ref = started.1["accountRef"].as_str().unwrap();
    let path = format!(
        "/v1/public/plugin-callback/github/{}/{account_ref}?handle=h-other",
        tenants.a.id
    );
    let (status, _, page) = http_bytes(gateway.addr, "GET", &path, "", None).await;
    let page = String::from_utf8(page).unwrap();
    assert_eq!(status, 400, "{page}");
    assert!(
        page.contains("took too long or was already finished"),
        "{page}"
    );
    let listed = call(&gateway, "GET", "/v1/connector-accounts", token, None).await;
    assert!(listed.1["items"].as_array().unwrap().is_empty());
    gateway.stop().await;
}
