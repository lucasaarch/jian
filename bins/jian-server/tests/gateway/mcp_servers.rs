//! Adding an MCP server through the gateway: it is tried before it is kept, a wrong one is told
//! why and not kept, credentials never come back, one service can have several accounts, and the
//! Cloud edition refuses a private address.

use std::time::Duration;

use serde_json::{Value, json};

use super::support::{Gateway, http_request, start_with_registry};

/// The gateway with the plugins the binary builds, as the edition it was built as.
async fn start(settings: jian_server::Settings) -> (Gateway, jian_testkit::TwoTenants) {
    start_with_registry(settings, jian_server_bin::plugins::builtin_plugins()).await
}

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
#[cfg(not(feature = "cloud"))]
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

// The fake listens on loopback: a gateway without `cloud` reaches it, the Cloud must not.
#[cfg(not(feature = "cloud"))]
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

#[cfg(not(feature = "cloud"))]
#[tokio::test]
async fn mcp_accounts_are_managed_for_the_workspace() {
    let (gateway, tenants) = start_public().await;
    let ctx = &tenants.a.ctx;
    let token = tenants.a.session.as_str();
    let url = serve().await;
    let agent = gateway
        .db
        .create_agent(
            ctx,
            &jian_store::NewAgent {
                name: "Mira".to_owned(),
                description: String::new(),
                role: None,
                instructions: String::new(),
                avatar: None,
            },
        )
        .await
        .unwrap();
    let scoped = json!({ "type": "agents", "agents": [agent.id.as_str()] });
    let mut private_server = server("Only Mira", &url);
    private_server["scope"] = scoped.clone();
    let create = call(
        &gateway,
        "POST",
        "/v1/mcp-servers",
        token,
        Some(private_server),
    )
    .await;
    assert_eq!(create.0, 400, "{}", create.1);

    let oauth = call(
        &gateway,
        "POST",
        "/v1/plugins/mcp/connect",
        token,
        Some(json!({
            "name": "Only Mira", "returnTo": REDIRECT, "scope": scoped,
            "settings": { "url": url.replace("/mcp", "/oauth/mcp"), "transport": "http" }
        })),
    )
    .await;
    assert_eq!(oauth.0, 400, "{}", oauth.1);
    assert!(names(&gateway, token).await.is_empty());

    let created = call(
        &gateway,
        "POST",
        "/v1/mcp-servers",
        token,
        Some(server("Docs", &url)),
    )
    .await;
    assert_eq!(created.0, 201, "{}", created.1);
    assert_eq!(created.1["scope"], json!({ "type": "shared" }));
    let id = created.1["id"].as_str().unwrap();
    let account_path = format!("/v1/connector-accounts/{id}");
    let changed = call(
        &gateway,
        "PATCH",
        &account_path,
        token,
        Some(json!({
            "scope": scoped, "name": "Private docs"
        })),
    )
    .await;
    assert_eq!(changed.0, 400, "{}", changed.1);
    assert_eq!(names(&gateway, token).await, ["Docs"]);

    let list_path = format!("/v1/agents/{}/connectors", agent.id);
    let choice_path = format!("{list_path}/{id}");
    let listed = call(&gateway, "GET", &list_path, token, None).await;
    assert_eq!(listed.0, 200, "{}", listed.1);
    assert_eq!(listed.1["items"][0]["id"], id);
    assert_eq!(listed.1["items"][0]["enabled"], true);
    let choice = call(
        &gateway,
        "PUT",
        &choice_path,
        token,
        Some(json!({ "enabled": false })),
    )
    .await;
    assert_eq!(choice.0, 200, "{}", choice.1);
    assert_eq!(choice.1["enabled"], false);
    gateway.stop().await;
}

#[cfg(not(feature = "cloud"))]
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

#[cfg(not(feature = "cloud"))]
const PUBLIC: &str = "http://localhost:3000";
#[cfg(not(feature = "cloud"))]
const REDIRECT: &str = "http://localhost:3000/oauth/done";

/// A gateway whose public URL is the page the sign-in returns to.
#[cfg(not(feature = "cloud"))]
async fn start_public() -> (Gateway, jian_testkit::TwoTenants) {
    start(jian_server::Settings {
        public_url: Some(jian_server::PublicUrl::parse(PUBLIC).unwrap()),
        ..jian_server::Settings::default()
    })
    .await
}

/// Starts signing in to the OAuth server at `{base}/oauth/mcp`; the answer is the status, the
/// address to approve at and the reference to finish with.
#[cfg(not(feature = "cloud"))]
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

#[cfg(not(feature = "cloud"))]
fn state_of(address: &str) -> String {
    url::Url::parse(address)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == "state")
        .unwrap()
        .1
        .into_owned()
}

#[cfg(not(feature = "cloud"))]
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

#[cfg(not(feature = "cloud"))]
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
    assert_eq!(done.1["scope"], json!({ "type": "shared" }));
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

#[cfg(not(feature = "cloud"))]
#[tokio::test]
async fn an_oauth_sign_in_comes_back_to_the_gateways_page_and_finishes_there() {
    let (gateway, tenants) = start_public().await;
    let token = tenants.a.session.as_str();
    let base = serve().await.trim_end_matches("/mcp").to_owned();

    // No returnTo: the authorization server is told to send the person to the gateway's page.
    let settings = json!({ "url": format!("{base}/oauth/mcp"), "transport": "http" });
    let started = call(
        &gateway,
        "POST",
        "/v1/plugins/mcp/connect",
        token,
        Some(json!({ "name": "wiki", "settings": settings })),
    )
    .await;
    assert_eq!(started.0, 200, "{}", started.1);
    let address = url::Url::parse(started.1["openUrl"].as_str().unwrap()).unwrap();
    let redirect = address
        .query_pairs()
        .find(|(key, _)| key == "redirect_uri")
        .unwrap()
        .1
        .into_owned();
    let account_ref = started.1["accountRef"].as_str().unwrap();
    assert_eq!(
        redirect,
        format!(
            "{PUBLIC}/v1/public/plugin-callback/mcp/{}/{account_ref}",
            tenants.a.id.as_str()
        )
    );
    let callback_path = url::Url::parse(&redirect).unwrap().path().to_owned();
    let state = state_of(address.as_str());

    // The authorization server's redirect, as the browser follows it: no token.
    let (status, page) = jian_server::testing::http_get(
        gateway.addr,
        &format!("{callback_path}?code=code-1&state={state}"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{page}");
    assert!(page.contains("MCP is connected"), "{page}");
    for secret in ["at-1", "rt-1", "code-1"] {
        assert!(!page.contains(secret), "{page}");
    }
    let done = call(
        &gateway,
        "GET",
        &format!("/v1/plugins/mcp/connect/{account_ref}"),
        token,
        None,
    )
    .await;
    assert_eq!(done.0, 200, "{}", done.1);
    assert_eq!(done.1["state"], "connected");
    assert_eq!(done.1["account"]["name"], "wiki");
    assert_eq!(done.1["account"]["plugin"], "mcp");
    gateway.stop().await;
}

#[cfg(not(feature = "cloud"))]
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

#[cfg(not(feature = "cloud"))]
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

#[cfg(feature = "cloud")]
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

/// A server added through the plugin's accounts, as the Settings page does.
#[cfg(not(feature = "cloud"))]
async fn add(gateway: &Gateway, token: &str, url: &str) -> String {
    let made = call(
        gateway,
        "POST",
        "/v1/mcp-servers",
        token,
        Some(server("docs", url)),
    )
    .await;
    assert_eq!(made.0, 201, "{}", made.1);
    made.1["id"].as_str().unwrap().to_owned()
}

#[allow(clippy::needless_pass_by_value)] // call sites build the headers inline with `json!`
fn change(name: &str, url: &str, headers: Value) -> Value {
    json!({ "name": name, "settings": { "url": url, "headers": headers } })
}

#[cfg(not(feature = "cloud"))]
#[tokio::test]
async fn a_server_is_listed_with_its_status_and_a_change_that_fails_leaves_it_as_it_was() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let token = tenants.a.session.as_str();
    let url = serve().await;
    let id = add(&gateway, token, &url).await;
    let path = format!("/v1/plugins/mcp/accounts/{id}");

    let listed = call(&gateway, "GET", "/v1/plugins/mcp/accounts", token, None).await;
    let item = &listed.1["items"][0];
    assert_eq!(item["status"], "connected", "{}", listed.1);
    assert_eq!(item["toolCount"], 2);
    assert_eq!(item["details"]["auth"], "headers");
    assert_eq!(item["details"]["headers"], json!(["Authorization"]));

    // A saved value is kept with `null`; a header left out is removed.
    let kept = change("wiki", &url, json!({ "Authorization": null }));
    let changed = call(&gateway, "PUT", &path, token, Some(kept)).await;
    assert_eq!(changed.0, 200, "{}", changed.1);
    assert_eq!(changed.1["name"], "wiki");
    assert_eq!(changed.1["details"]["headers"], json!(["Authorization"]));
    let dropped = change("wiki", &url, json!({}));
    let changed = call(&gateway, "PUT", &path, token, Some(dropped)).await;
    assert_eq!(changed.1["details"]["auth"], "none", "{}", changed.1);
    // A header that was never saved has no value to keep.
    let nothing = change("wiki", &url, json!({ "X-Key": null }));
    assert_eq!(
        call(&gateway, "PUT", &path, token, Some(nothing)).await.0,
        400
    );

    // A change the server does not answer to is refused with the reason and not kept, name too.
    let down = change(
        "other",
        "http://127.0.0.1:9/mcp",
        json!({ "Authorization": KEY }),
    );
    let refused = call(&gateway, "PUT", &path, token, Some(down)).await;
    assert_eq!(refused.0, 400);
    assert_eq!(refused.1["error"], "account_unreachable");
    let after = call(&gateway, "GET", "/v1/plugins/mcp/accounts", token, None).await;
    assert_eq!(after.1["items"][0]["name"], "wiki");
    assert_eq!(after.1["items"][0]["details"]["url"], url);
    assert!(!format!("{after:?}{refused:?}").contains("sk-synthetic"));
}

#[cfg(not(feature = "cloud"))]
#[tokio::test]
async fn an_edit_keeps_the_disabled_tools_and_a_corrected_secret_is_really_tried() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let side = &tenants.a;
    let token = side.session.as_str();
    let open = serve().await;
    let strict = open.replace("/mcp", "/oauth/mcp");
    let made = gateway
        .db
        .create_connector_account(
            &side.ctx,
            &jian_store::NewConnectorAccount {
                plugin: "mcp".to_owned(),
                kind: "server".to_owned(),
                name: "docs".to_owned(),
                scope: jian_store::ConnectorScope::Shared,
                unique_name: false,
                config: json!({ "transport": "http", "url": open, "auth": "none",
                                "disabledTools": ["write"] }),
            },
            None,
        )
        .await
        .unwrap();
    let path = format!("/v1/plugins/mcp/accounts/{}", made.id);
    let attempt = |key: &str| change("docs", &strict, json!({ "Authorization": key }));

    // The wrong token is refused and taken back; the right one is tried at once, not answered
    // from the failure just remembered for the same settings.
    let wrong = call(&gateway, "PUT", &path, token, Some(attempt("Bearer nope"))).await;
    assert_eq!(wrong.0, 400, "{}", wrong.1);
    let right = call(&gateway, "PUT", &path, token, Some(attempt("Bearer at-1"))).await;
    assert_eq!(right.0, 200, "{}", right.1);

    // The form does not carry the tools switched off, so they stay switched off.
    assert_eq!(right.1["toolCount"], 1, "{}", right.1);
    let kept = gateway
        .db
        .connector_account(&side.ctx, &made.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(kept.config["disabledTools"], json!(["write"]));
}

#[tokio::test]
async fn the_mcp_servers_of_the_other_tenant_are_not_listed_or_changed() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    for (actor, victim) in tenants.crossings() {
        let theirs = gateway
            .db
            .create_connector_account(
                &victim.ctx,
                &jian_store::NewConnectorAccount {
                    plugin: "mcp".to_owned(),
                    kind: "server".to_owned(),
                    name: "theirs".to_owned(),
                    scope: jian_store::ConnectorScope::Shared,
                    unique_name: false,
                    config: json!({ "transport": "http", "url": "http://127.0.0.1:9/mcp", "auth": "none" }),
                },
                None,
            )
            .await
            .unwrap();
        let token = actor.session.as_str();
        let listed = call(&gateway, "GET", "/v1/plugins/mcp/accounts", token, None).await;
        assert!(
            !listed.1.to_string().contains(theirs.id.as_str()),
            "{}",
            listed.1
        );
        let body = change("mine", "http://127.0.0.1:9/mcp", json!({}));
        let path = format!("/v1/plugins/mcp/accounts/{}", theirs.id);
        let got = call(&gateway, "PUT", &path, token, Some(body.clone())).await;
        assert_eq!(got.0, 404, "{}", got.1);
        let never = call(
            &gateway,
            "PUT",
            "/v1/plugins/mcp/accounts/cna_never",
            token,
            Some(body),
        )
        .await;
        assert_eq!(got, never);
    }
}
