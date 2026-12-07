//! An MCP server that calls with the current token of another account of the home: the token is
//! asked of the lender at each use, so a renewed one is the one sent, and it is never kept by the
//! borrower. A stub plugin is the lender.

use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountRef, Permission, Plugin, PluginRegistry, Secret, ToolDef, ToolError,
};
use jian_store::ConnectorAccountId;
use serde_json::{Value, json};

use super::support::{Gateway, http_request, seed_scoped_account, start_with_registry};

const PUBLIC: &str = "http://localhost:3000";

/// The plugin that lends: each ask gets a new token.
struct Lender {
    tokens: AtomicU32,
}

impl Plugin for Lender {
    fn id(&self) -> &'static str {
        "lender"
    }
    fn name(&self) -> &'static str {
        "Lender"
    }
    fn kinds(&self) -> &'static [&'static str] {
        &["token"]
    }
    fn permissions(&self) -> &'static [Permission] {
        &[Permission::Secret]
    }
    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        Vec::new()
    }
    fn call<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _tool: &'a str,
        _input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async { Ok(String::new()) })
    }
    fn borrow_token<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
    ) -> BoxFuture<'a, Result<Secret, ToolError>> {
        Box::pin(async move {
            let n = self.tokens.fetch_add(1, Ordering::SeqCst) + 1;
            Ok(Secret::new(format!("tok-{n}")))
        })
    }
}

fn registry() -> PluginRegistry {
    jian_server_bin::plugins::builtin_plugins().with(Arc::new(Lender {
        tokens: AtomicU32::new(0),
    }))
}

fn settings() -> jian_server::Settings {
    jian_server::Settings {
        public_url: Some(jian_server::PublicUrl::parse(PUBLIC).unwrap()),
        ..jian_server::Settings::default()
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

async fn agent(gateway: &Gateway, token: &str) -> String {
    let (status, made) = call(
        gateway,
        "POST",
        "/v1/agents",
        token,
        Some(json!({ "name": "helper" })),
    )
    .await;
    assert!(matches!(status, 200 | 201), "{made}");
    made["id"].as_str().unwrap().to_owned()
}

/// The headers an MCP server was called with, in order: `(authorization, extra)`.
#[cfg(not(feature = "cloud"))]
type Heard = Arc<std::sync::Mutex<Vec<(String, String)>>>;

#[cfg(not(feature = "cloud"))]
async fn serve_mcp() -> (String, Heard) {
    use axum::Router;
    use axum::extract::State;
    use axum::http::{HeaderMap, StatusCode, header};
    use axum::response::IntoResponse;
    use axum::routing::post;

    async fn mcp(
        State(heard): State<Heard>,
        headers: HeaderMap,
        body: String,
    ) -> axum::response::Response {
        let text = |name: &str| {
            headers
                .get(name)
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default()
                .to_owned()
        };
        heard
            .lock()
            .unwrap()
            .push((text("authorization"), text("x-extra")));
        let message: Value = serde_json::from_str(&body).unwrap();
        let result = match message["method"].as_str().unwrap_or_default() {
            "initialize" => json!({
                "protocolVersion": "2025-06-18", "capabilities": { "tools": {} },
                "serverInfo": { "name": "fake", "version": "1" },
            }),
            "tools/list" => {
                json!({ "tools": [{ "name": "lookup", "inputSchema": { "type": "object" } }] })
            }
            _ => return StatusCode::ACCEPTED.into_response(),
        };
        (
            [(header::CONTENT_TYPE, "application/json")],
            json!({ "jsonrpc": "2.0", "id": message["id"], "result": result }).to_string(),
        )
            .into_response()
    }
    let heard: Heard = Arc::default();
    let app = Router::new()
        .route("/mcp", post(mcp))
        .with_state(heard.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (base, heard)
}

#[cfg(not(feature = "cloud"))]
fn borrowing(url: &str, name: &str, from: &ConnectorAccountId) -> Value {
    json!({
        "name": name, "returnTo": format!("{PUBLIC}/settings"),
        "settings": {
            "url": url, "borrowFrom": from.as_str(), "disabledTools": ["get_me"],
            "headers": { "X-Extra": "kept" },
        },
    })
}

#[cfg(not(feature = "cloud"))]
#[tokio::test]
async fn an_mcp_server_borrows_the_current_token_of_another_account_and_never_keeps_it() {
    let (gateway, tenants) = start_with_registry(settings(), registry()).await;
    let token = tenants.a.session.as_str();
    let (base, heard) = serve_mcp().await;
    let lender = seed_scoped_account(
        &gateway,
        &tenants.a,
        ("lender", "token", "Acme"),
        jian_store::ConnectorScope::Shared,
        json!({}),
        Some("secret"),
    )
    .await
    .id;
    let url = format!("{base}/mcp");
    let path = "/v1/plugins/mcp/connect";

    let first = call(
        &gateway,
        "POST",
        path,
        token,
        Some(borrowing(&url, "Tools", &lender)),
    )
    .await;
    assert_eq!(first.0, 200, "{}", first.1);
    let second = call(
        &gateway,
        "POST",
        path,
        token,
        Some(borrowing(&url, "Tools 2", &lender)),
    )
    .await;
    assert_eq!(second.0, 200, "{}", second.1);
    // The account exists at once: there is no sign-in to wait for.
    assert_eq!(
        first.1["openUrl"].as_str(),
        Some(format!("{PUBLIC}/settings").as_str())
    );
    let list = call(&gateway, "GET", "/v1/connector-accounts", token, None).await;
    let named = |name: &str| {
        list.1["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["name"] == name)
            .cloned()
            .unwrap()
    };

    // Each use sends the token of that moment, so a renewed one is the one that goes out; the
    // other header goes with it. A use is a read of the server's tools.
    let reader = agent(&gateway, token).await;
    for name in ["Tools", "Tools 2"] {
        let probed = call(
            &gateway,
            "GET",
            &format!(
                "/v1/agents/{reader}/connectors/{}/tools",
                named(name)["id"].as_str().unwrap()
            ),
            token,
            None,
        )
        .await;
        assert_eq!(probed.0, 200, "{}", probed.1);
    }
    let heard = heard.lock().unwrap().clone();
    let bearers: Vec<&str> = heard.iter().map(|(auth, _)| auth.as_str()).collect();
    assert!(
        bearers.first().unwrap().starts_with("Bearer tok-"),
        "{bearers:?}"
    );
    assert_ne!(bearers.first(), bearers.last(), "{bearers:?}");
    assert!(heard.iter().all(|(_, extra)| extra == "kept"));

    // The token is in no listing, and not in the account's settings or its vault.
    let stored = gateway
        .db
        .connector_account(
            &tenants.a.ctx,
            &ConnectorAccountId::new(named("Tools")["id"].as_str().unwrap()),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(stored.config["borrowFrom"], lender.as_str());
    let vault = gateway
        .db
        .connector_account_secret(&tenants.a.ctx, &stored.id)
        .await
        .unwrap()
        .map(|s| s.expose().to_owned())
        .unwrap_or_default();
    for shown in [list.1.to_string(), stored.config.to_string(), vault] {
        assert!(!shown.contains("tok-"), "{shown}");
    }

    // The Authorization header is the borrowed token: it cannot also be set by hand.
    let mut forged = borrowing(&url, "Forged", &lender);
    forged["settings"]["headers"] = json!({ "Authorization": "Bearer mine" });
    let refused = call(&gateway, "POST", path, token, Some(forged)).await;
    assert_eq!(refused.0, 400, "{}", refused.1);
}

#[cfg(not(feature = "cloud"))]
#[tokio::test]
async fn a_suspended_lender_lends_no_token() {
    let (gateway, tenants) = start_with_registry(settings(), registry()).await;
    let token = tenants.a.session.as_str();
    let (base, heard) = serve_mcp().await;
    let lender = seed_scoped_account(
        &gateway,
        &tenants.a,
        ("lender", "token", "Acme"),
        jian_store::ConnectorScope::Shared,
        json!({}),
        Some("secret"),
    )
    .await
    .id;
    let url = format!("{base}/mcp");
    let made = call(
        &gateway,
        "POST",
        "/v1/plugins/mcp/connect",
        token,
        Some(borrowing(&url, "Tools", &lender)),
    )
    .await;
    assert_eq!(made.0, 200, "{}", made.1);
    let list = call(&gateway, "GET", "/v1/connector-accounts", token, None).await;
    let borrower = list.1["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["name"] == "Tools")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let reader = agent(&gateway, token).await;
    let probe = format!("/v1/agents/{reader}/connectors/{borrower}/tools");

    let suspended = jian_store::ConnectorAccountState::Suspended;
    let set = gateway
        .db
        .set_connector_account_state(&tenants.a.ctx, &lender, suspended);
    assert!(set.await.unwrap());
    let before = heard.lock().unwrap().len();
    call(&gateway, "GET", &probe, token, None).await;
    // The server was not called with a token, whatever the probe answered.
    let after = heard.lock().unwrap().clone();
    assert!(
        after[before..]
            .iter()
            .all(|(auth, _)| !auth.contains("tok-")),
        "{after:?}"
    );
    gateway.stop().await;
}
