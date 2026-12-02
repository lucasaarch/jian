//! Adding an MCP server through the gateway: it is tried before it is kept, a wrong one is told
//! why and not kept, credentials never come back, one service can have several accounts, and the
//! Cloud edition refuses a command server and a private address.

use std::time::Duration;

use serde_json::{Value, json};

use super::accounts::{open_settings, start};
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
    let (gateway, tenants) = start(open_settings()).await;
    let token = tenants.a.admin_session.as_str();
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
    assert!(
        names(&gateway, tenants.b.admin_session.as_str())
            .await
            .is_empty()
    );
}

#[cfg(not(feature = "multi-tenant"))]
#[tokio::test]
async fn a_server_that_is_down_or_wrongly_written_is_refused_with_a_reason_and_not_kept() {
    let (gateway, tenants) = start(open_settings()).await;
    let token = tenants.a.admin_session.as_str();

    let down = call(
        &gateway,
        "POST",
        "/v1/mcp-servers",
        token,
        Some(server("gone", "http://127.0.0.1:9/mcp")),
    )
    .await;
    assert_eq!(down.0, 400);
    assert_eq!(down.1["error"], "server_unreachable");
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
#[tokio::test]
async fn an_oauth_server_is_kept_unsigned_then_signed_in_with_the_state_it_was_given() {
    let (gateway, tenants) = start(open_settings()).await;
    let token = tenants.a.admin_session.as_str();
    let other = tenants.b.admin_session.as_str();
    let base = serve().await.trim_end_matches("/mcp").to_owned();
    let redirect = "http://localhost:3000/oauth/done";

    // It cannot answer before someone signs in, so it is kept without being tried.
    let made = call(
        &gateway,
        "POST",
        "/v1/mcp-servers",
        token,
        Some(json!({ "name": "wiki", "transport": "http", "oauth": true,
                     "url": format!("{base}/oauth/mcp") })),
    )
    .await;
    assert_eq!(made.0, 201, "{}", made.1);
    let id = made.1["id"].as_str().unwrap().to_owned();
    let login = format!("/v1/mcp-servers/{id}/login");
    let finish = format!("/v1/mcp-servers/{id}/login/finish");

    // Another workspace does not even see it.
    let hidden = call(
        &gateway,
        "POST",
        &login,
        other,
        Some(json!({ "redirectUri": redirect })),
    )
    .await;
    assert_eq!(hidden.0, 404);

    let started = call(
        &gateway,
        "POST",
        &login,
        token,
        Some(json!({ "redirectUri": redirect })),
    )
    .await;
    assert_eq!(started.0, 200, "{}", started.1);
    let address = started.1["authorizationUrl"].as_str().unwrap();
    assert!(
        address.starts_with(&format!("{base}/authorize?")),
        "{address}"
    );
    let state = url::Url::parse(address)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == "state")
        .unwrap()
        .1
        .into_owned();

    // A code with a state this login never made is refused, and nothing is stored.
    let forged = call(
        &gateway,
        "POST",
        &finish,
        token,
        Some(json!({ "code": "code-1", "state": "forged" })),
    )
    .await;
    assert_eq!(forged.0, 400);
    assert_eq!(forged.1["error"], "login_failed");

    // The right state trades the code for tokens, and the server is then tried with them.
    let done = call(
        &gateway,
        "POST",
        &finish,
        token,
        Some(json!({ "code": "code-1", "state": state })),
    )
    .await;
    assert_eq!(done.0, 200, "{}", done.1);
    assert_eq!(done.1["name"], "wiki");
    // A login finishes once.
    let again = call(
        &gateway,
        "POST",
        &finish,
        token,
        Some(json!({ "code": "code-1", "state": state })),
    )
    .await;
    assert_eq!(again.0, 400);

    let everything = format!(
        "{made:?}{started:?}{forged:?}{done:?}{:?}",
        call(&gateway, "GET", "/v1/connector-accounts", token, None).await
    );
    for secret in ["at-1", "rt-1"] {
        assert!(!everything.contains(secret), "{everything}");
    }
}

async fn new_agent(gateway: &Gateway, token: &str) -> String {
    let made = call(
        gateway,
        "POST",
        "/v1/agents",
        token,
        Some(json!({ "name": "pear", "visibility": "workspace" })),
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
    let (gateway, tenants) = start(open_settings()).await;
    let side = &tenants.a;
    let admin = side.admin_session.as_str();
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

    // A member who sees the agent reads the list, and chooses nothing.
    let member = side.member_session.as_str();
    assert_eq!(agent_servers(&gateway, member, &a).await.len(), 1);
    for (method, path, body) in [
        (
            "PUT",
            format!("/v1/agents/{a}/mcp-servers/{docs}"),
            Some(json!({ "enabled": true })),
        ),
        ("PUT", tools.clone(), Some(json!({ "tools": [] }))),
        ("GET", tools.clone(), None),
    ] {
        let got = call(&gateway, method, &path, member, body).await;
        assert_eq!(got.0, 403, "{method} {path}: {}", got.1);
    }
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
    let (gateway, tenants) = start(open_settings()).await;
    let admin = tenants.a.admin_session.as_str();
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
    let (gateway, tenants) = start(open_settings()).await;
    for (actor, victim) in tenants.crossings() {
        let agent = new_agent(&gateway, &victim.admin_session).await;
        let theirs = gateway
            .db
            .create_connector_account(
                &victim.ctx,
                &jian_store::Viewer {
                    account: victim.admin.account_id.clone(),
                    admin: true,
                },
                &jian_store::NewConnectorAccount {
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
        let token = actor.admin_session.as_str();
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
        let kept = call(&gateway, "GET", &base, &victim.admin_session, None).await;
        assert_eq!(kept.1["items"][0]["enabled"], true, "{}", kept.1);
    }
}

#[cfg(feature = "multi-tenant")]
#[tokio::test]
async fn the_cloud_edition_refuses_a_command_server_and_a_private_address() {
    let (gateway, tenants) = start(open_settings()).await;
    let token = tenants.a.admin_session.as_str();

    let command = json!({ "name": "local", "transport": "stdio", "command": "mcp-server-fs" });
    let got = call(&gateway, "POST", "/v1/mcp-servers", token, Some(command)).await;
    assert_eq!(got.0, 400);
    let refusal = if cfg!(feature = "mcp-stdio") {
        "no local process"
    } else {
        "not enabled in this build"
    };
    assert!(
        got.1["message"].as_str().unwrap().contains(refusal),
        "{}",
        got.1
    );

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

#[cfg(not(feature = "multi-tenant"))]
#[tokio::test]
async fn a_server_is_listed_with_its_status_and_a_change_that_fails_leaves_it_as_it_was() {
    let (gateway, tenants) = start(open_settings()).await;
    let token = tenants.a.admin_session.as_str();
    let url = serve().await;
    let made = call(
        &gateway,
        "POST",
        "/v1/mcp-servers",
        token,
        Some(server("docs", &url)),
    )
    .await;
    assert_eq!(made.0, 201, "{}", made.1);
    let id = made.1["id"].as_str().unwrap().to_owned();
    let path = format!("/v1/mcp-servers/{id}");

    // Tried when it was added, so it is known to work and what it offers.
    let listed = call(&gateway, "GET", "/v1/mcp-servers", token, None).await;
    let item = &listed.1["items"][0];
    assert_eq!(item["status"], "connected", "{}", listed.1);
    assert_eq!(item["toolCount"], 2);
    assert_eq!(item["auth"], "headers");
    assert_eq!(item["headers"], json!(["Authorization"]));

    // A saved value is kept with `null`; a header left out is removed.
    let kept = json!({ "name": "wiki", "url": url, "headers": { "Authorization": null } });
    let changed = call(&gateway, "PUT", &path, token, Some(kept)).await;
    assert_eq!(changed.0, 200, "{}", changed.1);
    assert_eq!(changed.1["name"], "wiki");
    assert_eq!(changed.1["headers"], json!(["Authorization"]));
    let dropped = json!({ "name": "wiki", "url": url, "headers": {} });
    let changed = call(&gateway, "PUT", &path, token, Some(dropped)).await;
    assert_eq!(changed.1["auth"], "none", "{}", changed.1);
    // A header that was never saved has no value to keep.
    let nothing = json!({ "name": "wiki", "url": url, "headers": { "X-Key": null } });
    assert_eq!(
        call(&gateway, "PUT", &path, token, Some(nothing)).await.0,
        400
    );

    // A change the server does not answer to is refused with the reason and not kept, name too.
    let down = json!({ "name": "other", "url": "http://127.0.0.1:9/mcp",
                       "headers": { "Authorization": KEY } });
    let refused = call(&gateway, "PUT", &path, token, Some(down)).await;
    assert_eq!(refused.0, 400);
    assert_eq!(refused.1["error"], "server_unreachable");
    let after = call(&gateway, "GET", "/v1/mcp-servers", token, None).await;
    assert_eq!(after.1["items"][0]["name"], "wiki");
    assert_eq!(after.1["items"][0]["url"], url);
    assert!(!format!("{after:?}{refused:?}").contains("sk-synthetic"));
}

#[tokio::test]
async fn the_mcp_servers_of_the_other_tenant_are_not_listed_or_changed() {
    let (gateway, tenants) = start(open_settings()).await;
    for (actor, victim) in tenants.crossings() {
        let theirs = gateway
            .db
            .create_connector_account(
                &victim.ctx,
                &jian_store::Viewer {
                    account: victim.admin.account_id.clone(),
                    admin: true,
                },
                &jian_store::NewConnectorAccount {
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
        let token = actor.admin_session.as_str();
        let listed = call(&gateway, "GET", "/v1/mcp-servers", token, None).await;
        // The actor's own server of the earlier round is theirs to see; the victim's is not.
        assert!(
            !listed.1.to_string().contains(theirs.id.as_str()),
            "{}",
            listed.1
        );
        let body = json!({ "name": "mine", "url": "http://127.0.0.1:9/mcp" });
        let path = format!("/v1/mcp-servers/{}", theirs.id);
        let got = call(&gateway, "PUT", &path, token, Some(body.clone())).await;
        assert_eq!(got.0, 404, "{}", got.1);
        let never = call(
            &gateway,
            "PUT",
            "/v1/mcp-servers/cna_never",
            token,
            Some(body),
        )
        .await;
        assert_eq!(got, never);
        let kept = call(
            &gateway,
            "GET",
            "/v1/mcp-servers",
            &victim.admin_session,
            None,
        )
        .await;
        assert_eq!(kept.1["items"][0]["name"], "theirs", "{}", kept.1);
    }
}

#[cfg(not(feature = "multi-tenant"))]
#[tokio::test]
async fn an_edit_keeps_the_disabled_tools_and_a_corrected_secret_is_really_tried() {
    let (gateway, tenants) = start(open_settings()).await;
    let side = &tenants.a;
    let token = side.admin_session.as_str();
    let open = serve().await;
    let strict = open.replace("/mcp", "/oauth/mcp");
    let viewer = jian_store::Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    };
    let made = gateway
        .db
        .create_connector_account(
            &side.ctx,
            &viewer,
            &jian_store::NewConnectorAccount {
                plugin: "mcp".to_owned(),
                kind: "server".to_owned(),
                name: "docs".to_owned(),
                scope: jian_store::ConnectorScope::Shared,
                config: json!({ "transport": "http", "url": open, "auth": "none",
                                "disabledTools": ["write"] }),
            },
            None,
        )
        .await
        .unwrap();
    let path = format!("/v1/mcp-servers/{}", made.id);
    let change =
        |key: &str| json!({ "name": "docs", "url": strict, "headers": { "Authorization": key } });

    // The wrong token is refused and taken back; the right one is tried at once, not answered
    // from the failure just remembered for the same settings.
    let wrong = call(&gateway, "PUT", &path, token, Some(change("Bearer nope"))).await;
    assert_eq!(wrong.0, 400, "{}", wrong.1);
    let right = call(&gateway, "PUT", &path, token, Some(change("Bearer at-1"))).await;
    assert_eq!(right.0, 200, "{}", right.1);

    // The form does not carry the tools switched off, so they stay switched off.
    assert_eq!(right.1["toolCount"], 1, "{}", right.1);
    let kept = gateway
        .db
        .connector_account(&side.ctx, &viewer, &made.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(kept.config["disabledTools"], json!(["write"]));
}
