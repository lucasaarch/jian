//! Adding an MCP server through the gateway: it is tried before it is kept, a wrong one is told
//! why and not kept, credentials never come back, one service can have several accounts, and the
//! Cloud edition refuses a private address.

use std::time::Duration;

use serde_json::{Value, json};

use super::support::start;
use super::support::{Gateway, http_request};

const KEY: &str = "Bearer sk-synthetic-header-value";

async fn call(
    gateway: &Gateway,
    method: &str,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> (u16, Value) {
    gateway.clock.advance(Duration::from_secs(1));
    // A server is added as any plugin's account is: the name and scope, and the rest as the
    // plugin's own settings.
    let (path, body) = if method == "POST" && path == "/v1/mcp-servers" {
        let mut settings = body.unwrap_or(Value::Null);
        let (name, scope) = (settings["name"].take(), settings["scope"].take());
        if let Some(map) = settings.as_object_mut() {
            map.remove("name");
            map.remove("scope");
        }
        let mut made = json!({ "name": name, "settings": settings });
        if !scope.is_null() {
            made["scope"] = scope;
        }
        ("/v1/plugins/mcp/accounts", Some(made))
    } else {
        (path, body)
    };
    let text = body.map(|b| b.to_string());
    let (status, answer) =
        http_request(gateway.addr, method, path, Some(token), text.as_deref()).await;
    (status, serde_json::from_str(&answer).unwrap_or(Value::Null))
}

/// A server that lists two tools and wants no more than that. `/mcp` is open; `/oauth/mcp` wants
/// the access token the same origin's authorization server gives (discovery, registration and a
/// token endpoint; the PKCE check is the plugin's own test).
#[cfg(not(feature = "multi-tenant"))]
async fn serve() -> String {
    use axum::http::{HeaderMap, StatusCode, header};
    use axum::response::IntoResponse;
    use axum::routing::{get, post};
    use axum::{Json, Router};

    async fn strict(headers: HeaderMap, body: String) -> axum::response::Response {
        let token = headers.get("authorization").and_then(|v| v.to_str().ok());
        if token != Some("Bearer at-1") {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        handle(body).await
    }

    async fn handle(body: String) -> axum::response::Response {
        let message: Value = serde_json::from_str(&body).unwrap();
        let result = match message["method"].as_str().unwrap_or_default() {
            "initialize" => json!({
                "protocolVersion": "2025-06-18",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "fake", "version": "1" },
            }),
            "tools/list" => json!({ "tools": [
                { "name": "lookup", "description": "Finds a page",
                  "inputSchema": { "type": "object" } },
                { "name": "write", "description": "Changes a page",
                  "inputSchema": { "type": "object" } },
            ] }),
            _ => return StatusCode::ACCEPTED.into_response(),
        };
        (
            [(header::CONTENT_TYPE, "application/json")],
            json!({ "jsonrpc": "2.0", "id": message["id"], "result": result }).to_string(),
        )
            .into_response()
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let meta = json!({
        "issuer": base,
        "authorization_endpoint": format!("{base}/authorize"),
        "token_endpoint": format!("{base}/token"),
        "registration_endpoint": format!("{base}/register"),
    });
    let app = Router::new()
        .route("/mcp", post(handle))
        .route("/oauth/mcp", post(strict))
        .route(
            "/.well-known/oauth-authorization-server",
            get(move || async move { Json(meta) }),
        )
        .route(
            "/register",
            post(|| async {
                (
                    StatusCode::CREATED,
                    Json(json!({ "client_id": "client-1" })),
                )
            }),
        )
        .route(
            "/token",
            post(|| async {
                Json(json!({ "access_token": "at-1", "refresh_token": "rt-1", "expires_in": 3600 }))
            }),
        );
    let url = format!("{base}/mcp");
    tokio::spawn(async move { axum::serve(listener, app).await });
    url
}

fn server(name: &str, url: &str) -> Value {
    json!({ "name": name, "transport": "http", "url": url, "headers": { "Authorization": KEY } })
}

async fn names(gateway: &Gateway, token: &str) -> Vec<String> {
    let list = call(gateway, "GET", "/v1/connector-accounts", token, None)
        .await
        .1;
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["name"].as_str().unwrap().to_owned())
        .collect()
}

// The fake listens on loopback: a gateway without `multi-tenant` reaches it, the Cloud must not.
#[cfg(not(feature = "multi-tenant"))]
#[tokio::test]
async fn a_server_that_answers_is_kept_renamed_and_never_shows_its_headers() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let token = tenants.a.session.as_str();
    let url = serve().await;

    // Two accounts of the same service, with different names.
    let one = call(
        &gateway,
        "POST",
        "/v1/mcp-servers",
        token,
        Some(server("docs", &url)),
    )
    .await;
    assert_eq!(one.0, 201, "{}", one.1);
    let two = call(
        &gateway,
        "POST",
        "/v1/mcp-servers",
        token,
        Some(server("docs two", &url)),
    )
    .await;
    assert_eq!(two.0, 201, "{}", two.1);
    assert_eq!(one.1["plugin"], "mcp");
    assert_eq!(names(&gateway, token).await, ["docs", "docs two"]);

    // Renamed through the account routes.
    let id = one.1["id"].as_str().unwrap();
    let path = format!("/v1/connector-accounts/{id}");
    let renamed = call(
        &gateway,
        "PATCH",
        &path,
        token,
        Some(json!({ "name": "wiki" })),
    )
    .await;
    assert_eq!(renamed.0, 200);
    assert_eq!(names(&gateway, token).await, ["wiki", "docs two"]);

    // No body carries the header value, and the other tenant sees nothing.
    let everything = format!(
        "{one:?}{two:?}{renamed:?}{:?}",
        call(&gateway, "GET", "/v1/connector-accounts", token, None).await
    );
    assert!(!everything.contains("sk-synthetic"), "{everything}");
    assert!(names(&gateway, tenants.b.session.as_str()).await.is_empty());
}

#[cfg(not(feature = "multi-tenant"))]
#[tokio::test]
async fn a_server_that_is_down_or_wrongly_written_is_refused_with_a_reason_and_not_kept() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let token = tenants.a.session.as_str();

    let down = call(
        &gateway,
        "POST",
        "/v1/mcp-servers",
        token,
        Some(server("gone", "http://127.0.0.1:9/mcp")),
    )
    .await;
    assert_eq!(down.0, 400);
    assert_eq!(down.1["error"], "account_unreachable");
    assert!(
        down.1["message"]
            .as_str()
            .unwrap()
            .contains("could not reach"),
        "{}",
        down.1
    );
    assert!(!down.1.to_string().contains("sk-synthetic"));

    for bad in [
        server("file", "file:///etc/passwd"),
        server("userinfo", "http://user:pw@127.0.0.1/mcp"),
        json!({ "name": "split", "transport": "http", "url": "http://127.0.0.1:9/mcp",
                "headers": { "X-A\r\nB": "v" } }),
        json!({ "name": "  ", "transport": "http", "url": "http://127.0.0.1:9/mcp" }),
    ] {
        let got = call(
            &gateway,
            "POST",
            "/v1/mcp-servers",
            token,
            Some(bad.clone()),
        )
        .await;
        assert_eq!(got.0, 400, "{bad}");
        assert_eq!(got.1["error"], "invalid_input", "{bad}");
    }
    // Nothing of those stayed.
    assert!(names(&gateway, token).await.is_empty());
}

#[cfg(not(feature = "multi-tenant"))]
const PUBLIC: &str = "http://localhost:3000";
#[cfg(not(feature = "multi-tenant"))]
const REDIRECT: &str = "http://localhost:3000/oauth/done";

/// A gateway whose public URL is the page the sign-in returns to.
#[cfg(not(feature = "multi-tenant"))]
async fn start_public() -> (Gateway, jian_testkit::TwoTenants) {
    start(jian_server::Settings {
        public_url: Some(jian_server::PublicUrl::parse(PUBLIC).unwrap()),
        ..jian_server::Settings::default()
    })
    .await
}

/// Starts signing in to the OAuth server at `{base}/oauth/mcp`; the answer is the status, the
/// address to approve at and the reference to finish with.
#[cfg(not(feature = "multi-tenant"))]
async fn connect(gateway: &Gateway, token: &str, base: &str, settings: Value) -> (u16, Value) {
    let mut settings = settings;
    if settings.get("accountId").is_none() {
        settings["url"] = json!(format!("{base}/oauth/mcp"));
        settings["transport"] = json!("http");
    }
    call(
        gateway,
        "POST",
        "/v1/plugins/mcp/connect",
        token,
        Some(json!({ "name": "wiki", "returnTo": REDIRECT, "settings": settings })),
    )
    .await
}

#[cfg(not(feature = "multi-tenant"))]
fn state_of(address: &str) -> String {
    url::Url::parse(address)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == "state")
        .unwrap()
        .1
        .into_owned()
}

#[cfg(not(feature = "multi-tenant"))]
async fn finish(gateway: &Gateway, token: &str, account_ref: &str, state: &str) -> (u16, Value) {
    call(
        gateway,
        "POST",
        "/v1/plugins/mcp/connect/finish",
        token,
        Some(json!({ "accountRef": account_ref, "params": { "code": "code-1", "state": state } })),
    )
    .await
}

#[cfg(not(feature = "multi-tenant"))]
#[tokio::test]
async fn an_oauth_server_is_made_by_signing_in_with_the_state_it_was_given() {
    let (gateway, tenants) = start_public().await;
    let token = tenants.a.session.as_str();
    let other = tenants.b.session.as_str();
    let base = serve().await.trim_end_matches("/mcp").to_owned();

    // Nothing is kept until someone has signed in: the server cannot answer before.
    let started = connect(&gateway, token, &base, json!({})).await;
    assert_eq!(started.0, 200, "{}", started.1);
    assert!(names(&gateway, token).await.is_empty());
    let address = started.1["openUrl"].as_str().unwrap();
    assert!(
        address.starts_with(&format!("{base}/authorize?")),
        "{address}"
    );
    let account_ref = started.1["accountRef"].as_str().unwrap();
    let state = state_of(address);

    // Another workspace does not even see it.
    let hidden = finish(&gateway, other, account_ref, &state).await;
    assert_eq!(hidden.0, 404);

    // A code with a state this login never made is refused, and nothing is stored.
    let forged = finish(&gateway, token, account_ref, "forged").await;
    assert_eq!(forged.0, 400);
    assert_eq!(forged.1["error"], "refused");
    assert!(names(&gateway, token).await.is_empty());

    // A refused attempt is spent: signing in starts over, and the right state then makes the
    // account with the tokens the code was traded for.
    let started = connect(&gateway, token, &base, json!({})).await;
    let address = started.1["openUrl"].as_str().unwrap();
    let account_ref = started.1["accountRef"].as_str().unwrap();
    let state = state_of(address);
    let done = finish(&gateway, token, account_ref, &state).await;
    assert_eq!(done.0, 201, "{}", done.1);
    assert_eq!(done.1["name"], "wiki");
    assert_eq!(done.1["plugin"], "mcp");
    assert_eq!(names(&gateway, token).await, ["wiki"]);
    // A login finishes once.
    let again = finish(&gateway, token, account_ref, &state).await;
    assert_eq!(again.0, 404);
    assert_eq!(names(&gateway, token).await, ["wiki"]);

    let everything = format!(
        "{started:?}{forged:?}{done:?}{:?}",
        call(&gateway, "GET", "/v1/connector-accounts", token, None).await
    );
    for secret in ["at-1", "rt-1"] {
        assert!(!everything.contains(secret), "{everything}");
    }
    // The token it got is the one the server accepts.
    let id = done.1["id"].as_str().unwrap();
    let ctx = &tenants.a.ctx;
    let vault = gateway
        .db
        .connector_account_secret(ctx, &jian_store::ConnectorAccountId::new(id))
        .await
        .unwrap()
        .unwrap();
    assert!(vault.expose().contains("at-1"));
    gateway.stop().await;
}

#[cfg(not(feature = "multi-tenant"))]
#[tokio::test]
async fn signing_in_again_to_an_account_keeps_the_account_and_replaces_its_tokens() {
    let (gateway, tenants) = start_public().await;
    let token = tenants.a.session.as_str();
    let other = tenants.b.session.as_str();
    let base = serve().await.trim_end_matches("/mcp").to_owned();
    let ctx = &tenants.a.ctx;

    let started = connect(&gateway, token, &base, json!({})).await;
    let state = state_of(started.1["openUrl"].as_str().unwrap());
    let made = finish(
        &gateway,
        token,
        started.1["accountRef"].as_str().unwrap(),
        &state,
    )
    .await;
    let id = made.1["id"].as_str().unwrap().to_owned();
    let account_id = jian_store::ConnectorAccountId::new(id.as_str());
    // The tokens lapsed for good: the vault now holds something the server refuses.
    gateway
        .db
        .replace_connector_secret(
            ctx,
            &account_id,
            &jian_store::secrets::Secret::new(r#"{"oauth":{"access_token":"stale"}}"#),
        )
        .await
        .unwrap();

    // The same account, signed in again through the same routes.
    let again = connect(&gateway, token, &base, json!({ "accountId": id })).await;
    assert_eq!(again.0, 200, "{}", again.1);
    let address = again.1["openUrl"].as_str().unwrap();
    assert!(
        address.starts_with(&format!("{base}/authorize?")),
        "{address}"
    );
    let state = state_of(address);
    let done = finish(
        &gateway,
        token,
        again.1["accountRef"].as_str().unwrap(),
        &state,
    )
    .await;
    assert_eq!(done.0, 201, "{}", done.1);
    assert_eq!(done.1["id"], id);
    assert_eq!(names(&gateway, token).await, ["wiki"]);
    let vault = gateway
        .db
        .connector_account_secret(ctx, &account_id)
        .await
        .unwrap()
        .unwrap();
    assert!(vault.expose().contains("at-1") && !vault.expose().contains("stale"));

    // Someone else's account, or one that is not an MCP server's, is not theirs to sign in to.
    let theirs = connect(&gateway, other, &base, json!({ "accountId": id })).await;
    assert_eq!(theirs.0, 400, "{}", theirs.1);
    let missing = connect(&gateway, token, &base, json!({ "accountId": "cna_nope" })).await;
    assert_eq!(missing.0, 400, "{}", missing.1);
    gateway.stop().await;
}

#[cfg(not(feature = "multi-tenant"))]
#[tokio::test]
async fn signing_in_again_to_another_plugins_account_is_refused_and_changes_nothing() {
    use jian_plugin_api::PluginRegistry;
    let gateway = Gateway::start_with_plugins(
        jian_server::Settings {
            public_url: Some(jian_server::PublicUrl::parse(PUBLIC).unwrap()),
            ..jian_server::Settings::default()
        },
        PluginRegistry::new()
            .with_all(jian_plugin_echo::plugins())
            .with_all(jian_plugin_mcp::plugins()),
    )
    .await;
    let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
    let token = tenants.a.session.as_str();
    let base = serve().await.trim_end_matches("/mcp").to_owned();

    // An account of the echo plugin, with a secret of its own.
    let started = call(
        &gateway,
        "POST",
        "/v1/plugins/echo/connect",
        token,
        Some(json!({ "name": "ops", "returnTo": REDIRECT })),
    )
    .await;
    let echo = call(
        &gateway,
        "POST",
        "/v1/plugins/echo/connect/finish",
        token,
        Some(json!({ "accountRef": started.1["accountRef"] })),
    )
    .await;
    assert_eq!(echo.0, 201, "{}", echo.1);
    let id = echo.1["id"].as_str().unwrap();
    let account_id = jian_store::ConnectorAccountId::new(id);
    let ctx = &tenants.a.ctx;
    let sealed = jian_store::secrets::Secret::new("echo-secret");
    gateway
        .db
        .replace_connector_secret(ctx, &account_id, &sealed)
        .await
        .unwrap();

    let refused = connect(&gateway, token, &base, json!({ "accountId": id })).await;
    assert_eq!(refused.0, 400, "{}", refused.1);
    assert_eq!(names(&gateway, token).await, ["ops"]);
    let kept = gateway
        .db
        .connector_account_secret(ctx, &account_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(kept.expose(), "echo-secret");
    gateway.stop().await;
}

async fn new_agent(gateway: &Gateway, token: &str) -> String {
    let made = call(
        gateway,
        "POST",
        "/v1/agents",
        token,
        Some(json!({ "name": "pear" })),
    )
    .await;
    assert_eq!(made.0, 201, "{}", made.1);
    made.1["id"].as_str().unwrap().to_owned()
}

#[cfg(not(feature = "multi-tenant"))]
async fn add_server(
    gateway: &Gateway,
    token: &str,
    name: &str,
    url: &str,
    own: Option<&str>,
) -> String {
    let mut body = server(name, url);
    if let Some(agent) = own {
        body["scope"] = json!({ "type": "agents", "agents": [agent] });
    }
    let made = call(gateway, "POST", "/v1/mcp-servers", token, Some(body)).await;
    assert_eq!(made.0, 201, "{}", made.1);
    made.1["id"].as_str().unwrap().to_owned()
}

/// `(name, enabled, tools, replacedBy)` of the agent's servers, as the list says them.
#[cfg(not(feature = "multi-tenant"))]
async fn agent_servers(
    gateway: &Gateway,
    token: &str,
    agent: &str,
) -> Vec<(String, bool, Value, Value)> {
    let path = format!("/v1/agents/{agent}/mcp-servers");
    let list = call(gateway, "GET", &path, token, None).await;
    assert_eq!(list.0, 200, "{}", list.1);
    list.1["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["name"].as_str().unwrap().to_owned(),
                s["enabled"].as_bool().unwrap(),
                s["tools"].clone(),
                s["replacedBy"].clone(),
            )
        })
        .collect()
}

#[cfg(not(feature = "multi-tenant"))]
#[tokio::test]
async fn an_agent_switches_a_workspace_server_off_and_chooses_its_tools_alone() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let side = &tenants.a;
    let admin = side.session.as_str();
    let url = serve().await;
    let docs = add_server(&gateway, admin, "docs", &url, None).await;
    let (a, b) = (
        new_agent(&gateway, admin).await,
        new_agent(&gateway, admin).await,
    );

    // Nobody chose: on, every tool.
    let all = ("docs".to_owned(), true, Value::Null, Value::Null);
    assert_eq!(
        agent_servers(&gateway, admin, &a).await,
        std::slice::from_ref(&all)
    );

    // What the server offers, with what the model reads of each.
    let tools = format!("/v1/agents/{a}/mcp-servers/{docs}/tools");
    let offered = call(&gateway, "GET", &tools, admin, None).await;
    assert_eq!(offered.0, 200, "{}", offered.1);
    assert_eq!(
        offered.1["items"],
        json!([
            { "name": "lookup", "description": "Finds a page" },
            { "name": "write", "description": "Changes a page" },
        ])
    );

    let only = call(
        &gateway,
        "PUT",
        &tools,
        admin,
        Some(json!({ "tools": ["lookup"] })),
    )
    .await;
    assert_eq!(only.0, 200, "{}", only.1);
    assert_eq!(only.1["tools"], json!(["lookup"]));
    let off = call(
        &gateway,
        "PUT",
        &format!("/v1/agents/{a}/mcp-servers/{docs}"),
        admin,
        Some(json!({ "enabled": false })),
    )
    .await;
    assert_eq!(off.0, 200, "{}", off.1);
    // Off keeps the tools chosen; the server itself (its name, who made it) is not touched.
    assert_eq!(
        agent_servers(&gateway, admin, &a).await,
        [("docs".to_owned(), false, json!(["lookup"]), Value::Null)]
    );
    assert_eq!(agent_servers(&gateway, admin, &b).await, [all]);
    assert_eq!(names(&gateway, admin).await, ["docs"]);

    // `null` is every tool again.
    let every = call(
        &gateway,
        "PUT",
        &tools,
        admin,
        Some(json!({ "tools": null })),
    )
    .await;
    assert_eq!(every.1["tools"], Value::Null);

    // Whoever is signed in to the home reads the list and chooses too.
    let member = side.session.as_str();
    assert_eq!(agent_servers(&gateway, member, &a).await.len(), 1);
    let path = format!("/v1/agents/{a}/mcp-servers/{docs}");
    let got = call(
        &gateway,
        "PUT",
        &path,
        member,
        Some(json!({ "enabled": true })),
    )
    .await;
    assert_eq!(got.0, 200, "{}", got.1);
    // A server that is not there, or an agent that is not, is a 404.
    for path in [
        format!("/v1/agents/{a}/mcp-servers/cna_never"),
        format!("/v1/agents/agt_never/mcp-servers/{docs}"),
    ] {
        let got = call(
            &gateway,
            "PUT",
            &path,
            admin,
            Some(json!({ "enabled": false })),
        )
        .await;
        assert_eq!(got.0, 404, "{path}");
    }
    // A name too long is refused and nothing is kept.
    let long = call(
        &gateway,
        "PUT",
        &tools,
        admin,
        Some(json!({ "tools": ["x".repeat(200)] })),
    )
    .await;
    assert_eq!(long.0, 400, "{}", long.1);
}

#[cfg(not(feature = "multi-tenant"))]
#[tokio::test]
async fn an_agents_own_server_takes_the_workspaces_place_until_it_is_switched_off() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let admin = tenants.a.session.as_str();
    let url = serve().await;
    add_server(&gateway, admin, "Docs", &url, None).await;
    let (a, b) = (
        new_agent(&gateway, admin).await,
        new_agent(&gateway, admin).await,
    );
    let own = add_server(&gateway, admin, "docs", &url, Some(&a)).await;

    let replaced = |servers: &[(String, bool, Value, Value)]| servers[0].3.clone();
    let for_a = agent_servers(&gateway, admin, &a).await;
    assert_eq!(for_a.len(), 2);
    assert_eq!(replaced(&for_a), json!(own));
    assert_eq!(for_a[1].3, Value::Null);
    // The other agent has only the workspace's, and nothing replaces it.
    let for_b = agent_servers(&gateway, admin, &b).await;
    assert_eq!(for_b, [("Docs".to_owned(), true, Value::Null, Value::Null)]);

    // Off, the agent's own hides nothing: the workspace's is the agent's again.
    let off = call(
        &gateway,
        "PUT",
        &format!("/v1/agents/{a}/mcp-servers/{own}"),
        admin,
        Some(json!({ "enabled": false })),
    )
    .await;
    assert_eq!(off.0, 200, "{}", off.1);
    let after = agent_servers(&gateway, admin, &a).await;
    assert_eq!(replaced(&after), Value::Null);
    assert!(!after[1].1);
    // And another agent cannot choose about a server made for this one.
    let foreign = call(
        &gateway,
        "PUT",
        &format!("/v1/agents/{b}/mcp-servers/{own}"),
        admin,
        Some(json!({ "enabled": true })),
    )
    .await;
    assert_eq!(foreign.0, 404);
}

#[tokio::test]
async fn the_mcp_servers_of_an_agent_of_the_other_tenant_are_out_of_reach() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    for (actor, victim) in tenants.crossings() {
        let agent = new_agent(&gateway, &victim.session).await;
        let theirs = gateway
            .db
            .create_connector_account(
                &victim.ctx,
                &jian_store::NewConnectorAccount {
                    unique_name: false,
                    plugin: "mcp".to_owned(),
                    kind: "server".to_owned(),
                    name: "theirs".to_owned(),
                    scope: jian_store::ConnectorScope::Shared,
                    config: json!({ "transport": "http", "url": "http://127.0.0.1:9/mcp", "auth": "none" }),
                },
                None,
            )
            .await
            .unwrap();
        let base = format!("/v1/agents/{agent}/mcp-servers");
        let token = actor.session.as_str();
        // Naming their agent is the same 404 as naming one that never existed.
        let aimed = [
            ("GET", base.clone(), None),
            (
                "PUT",
                format!("{base}/{}", theirs.id),
                Some(json!({ "enabled": false })),
            ),
            ("GET", format!("{base}/{}/tools", theirs.id), None),
            (
                "PUT",
                format!("{base}/{}/tools", theirs.id),
                Some(json!({ "tools": [] })),
            ),
        ];
        for (method, path, body) in aimed {
            let never = path
                .replace(&agent, "agt_never")
                .replace(theirs.id.as_str(), "cna_never");
            let got = call(&gateway, method, &path, token, body.clone()).await;
            assert_eq!(got.0, 404, "{method} {path}: {}", got.1);
            assert_eq!(got, call(&gateway, method, &never, token, body).await);
        }
        // The victim's choice was never written, and their own agent still lists the server on.
        let kept = call(&gateway, "GET", &base, &victim.session, None).await;
        assert_eq!(kept.1["items"][0]["enabled"], true, "{}", kept.1);
    }
}

#[cfg(feature = "multi-tenant")]
#[tokio::test]
async fn the_cloud_edition_refuses_a_private_address() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let token = tenants.a.session.as_str();

    for url in [
        "http://127.0.0.1:9/mcp",
        "http://169.254.169.254/latest",
        "http://localhost:9/",
    ] {
        let got = call(
            &gateway,
            "POST",
            "/v1/mcp-servers",
            token,
            Some(server("lan", url)),
        )
        .await;
        assert_eq!(got.0, 400, "{url}");
        assert!(
            got.1["message"]
                .as_str()
                .unwrap()
                .contains("private network"),
            "{url}: {}",
            got.1
        );
    }
    assert!(names(&gateway, token).await.is_empty());
}
