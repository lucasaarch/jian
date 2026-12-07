//! The generic connect routes through the gateway, with the echo plugin: the reference is minted
//! by the gateway, `return_to` must be the gateway's own, a reference is good once, and only the
//! owner connects. The callback page finishes a connect for the browser that comes back, with
//! nothing but the state to go by.

use jian_plugin_api::PluginRegistry;
use jian_server::{PublicUrl, Settings};
use jian_testkit::Side;
use serde_json::{Value, json};

use super::support::{Gateway, http_request};

/// A second plugin, which a connect started for another one is not for.
struct Other;

impl jian_plugin_api::Plugin for Other {
    fn id(&self) -> &'static str {
        "other"
    }
    fn name(&self) -> &'static str {
        "Other"
    }
    fn kinds(&self) -> &'static [&'static str] {
        &["token"]
    }
    fn permissions(&self) -> &'static [jian_plugin_api::Permission] {
        &[]
    }
    fn tools(&self, _account: &jian_plugin_api::AccountRef) -> Vec<jian_plugin_api::ToolDef> {
        Vec::new()
    }
    fn call<'a>(
        &'a self,
        _ctx: &'a jian_plugin_api::AccountContext<'a>,
        _tool: &'a str,
        _input: &'a Value,
    ) -> futures_util::future::BoxFuture<'a, Result<String, jian_plugin_api::ToolError>> {
        Box::pin(async { Ok(String::new()) })
    }
}

const PUBLIC: &str = "https://jian.example.com";

async fn start_gateway() -> (Gateway, jian_testkit::TwoTenants) {
    let settings = Settings {
        public_url: Some(PublicUrl::parse(PUBLIC).unwrap()),
        ..Settings::default()
    };
    let gateway = Gateway::start_with_plugins(
        settings,
        PluginRegistry::new().with_all(jian_plugin_echo::plugins()),
    )
    .await;
    let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
    (gateway, tenants)
}

async fn post(gateway: &Gateway, path: &str, token: &str, body: Value) -> (u16, Value) {
    let (status, text) = http_request(
        gateway.addr,
        "POST",
        path,
        Some(token),
        Some(&body.to_string()),
    )
    .await;
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

async fn begin(gateway: &Gateway, side: &Side, name: &str) -> String {
    let (status, started) = post(
        gateway,
        "/v1/plugins/echo/connect",
        &side.owner_token,
        json!({ "name": name, "returnTo": format!("{PUBLIC}/settings/connect") }),
    )
    .await;
    assert_eq!(status, 200, "{started}");
    started["accountRef"].as_str().unwrap().to_owned()
}

/// The accounts these tests' plugins made: the seed may hold others.
async fn accounts(gateway: &Gateway, side: &Side) -> usize {
    gateway
        .db
        .list_connector_accounts(&side.ctx, None, 100)
        .await
        .unwrap()
        .items
        .iter()
        .filter(|account| matches!(account.plugin.as_str(), "echo" | "other"))
        .count()
}

#[tokio::test]
async fn start_mints_an_account_ref_and_finish_creates_the_account() {
    let (gateway, tenants) = start_gateway().await;
    let side = &tenants.a;
    let (status, started) = post(
        &gateway,
        "/v1/plugins/echo/connect",
        &side.owner_token,
        json!({ "name": "ops", "returnTo": format!("{PUBLIC}/settings/connect"), "settings": {} }),
    )
    .await;
    assert_eq!(status, 200, "{started}");
    let account_ref = started["accountRef"].as_str().unwrap();
    // 128 random bits, URL-safe and unpadded. Tenant ownership stays in the server-side store.
    assert_eq!(account_ref.len(), 22);
    assert!(
        account_ref
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    );
    assert_eq!(
        started["openUrl"],
        format!("{PUBLIC}/settings/connect?state={account_ref}&handle=echo")
    );
    assert_eq!(accounts(&gateway, side).await, 0);

    let (status, account) = post(
        &gateway,
        "/v1/plugins/echo/connect/finish",
        &side.owner_token,
        json!({ "accountRef": account_ref, "handle": "echo", "params": {} }),
    )
    .await;
    assert_eq!(status, 201, "{account}");
    assert_eq!(account["plugin"], "echo");
    assert_eq!(account["name"], "ops");
    assert_eq!(accounts(&gateway, side).await, 1);

    // The reference is spent.
    let (status, _) = post(
        &gateway,
        "/v1/plugins/echo/connect/finish",
        &side.owner_token,
        json!({ "accountRef": account_ref }),
    )
    .await;
    assert_eq!(status, 404);
    assert_eq!(accounts(&gateway, side).await, 1);
    gateway.stop().await;
}

#[tokio::test]
async fn return_to_outside_the_public_url_is_a_400() {
    let (gateway, tenants) = start_gateway().await;
    for return_to in [
        "https://evil.example.com/settings",
        "https://jian.example.com.evil.com/",
        "https://jian.example.com@evil.com/",
        "http://jian.example.com/settings",
        "/settings",
        "javascript:alert(1)",
    ] {
        let (status, body) = post(
            &gateway,
            "/v1/plugins/echo/connect",
            &tenants.a.owner_token,
            json!({ "name": "ops", "returnTo": return_to }),
        )
        .await;
        assert_eq!(status, 400, "{return_to}: {body}");
        assert_eq!(body["error"], "invalid_return_to");
    }
    gateway.stop().await;
}

#[tokio::test]
async fn finish_with_an_unknown_or_used_account_ref_is_a_404_and_creates_nothing() {
    let (gateway, tenants) = start_gateway().await;
    let side = &tenants.a;
    let finish = |account_ref: String| {
        let gateway = &gateway;
        async move {
            post(
                gateway,
                "/v1/plugins/echo/connect/finish",
                &side.owner_token,
                json!({ "accountRef": account_ref }),
            )
            .await
            .0
        }
    };
    assert_eq!(finish("never-minted".to_owned()).await, 404);

    // Used.
    let used = begin(&gateway, side, "once").await;
    assert_eq!(finish(used.clone()).await, 201);
    assert_eq!(finish(used).await, 404);
    assert_eq!(accounts(&gateway, side).await, 1);
    gateway.stop().await;
}

#[tokio::test]
async fn a_machine_token_cannot_connect() {
    let (gateway, tenants) = start_gateway().await;
    let side = &tenants.a;
    for path in [
        "/v1/plugins/echo/connect",
        "/v1/plugins/echo/connect/finish",
    ] {
        let (status, _) = post(
            &gateway,
            path,
            &side.machine_token,
            json!({ "name": "ops", "returnTo": PUBLIC, "accountRef": "x" }),
        )
        .await;
        assert_eq!(status, 403, "{path}");
    }
    gateway.stop().await;
}

#[tokio::test]
async fn an_unknown_plugin_is_a_404() {
    let (gateway, tenants) = start_gateway().await;
    let side = &tenants.a;
    for path in [
        "/v1/plugins/nope/connect",
        "/v1/plugins/nope/connect/finish",
    ] {
        let (status, _) = post(
            &gateway,
            path,
            &side.owner_token,
            json!({ "name": "ops", "returnTo": PUBLIC, "accountRef": "x" }),
        )
        .await;
        assert_eq!(status, 404, "{path}");
    }
    gateway.stop().await;
}

#[tokio::test]
async fn tenant_b_cannot_finish_the_connect_tenant_a_started() {
    let (gateway, tenants) = start_gateway().await;
    for (actor, victim) in tenants.crossings() {
        let account_ref = begin(&gateway, victim, "theirs").await;
        let before = accounts(&gateway, actor).await;
        let (status, _) = post(
            &gateway,
            "/v1/plugins/echo/connect/finish",
            &actor.owner_token,
            json!({ "accountRef": account_ref }),
        )
        .await;
        assert_eq!(status, 404);
        assert_eq!(accounts(&gateway, actor).await, before);
        // The attempt did not spend the victim's reference.
        let (status, _) = post(
            &gateway,
            "/v1/plugins/echo/connect/finish",
            &victim.owner_token,
            json!({ "accountRef": account_ref }),
        )
        .await;
        assert_eq!(status, 201);
    }
    gateway.stop().await;
}

#[tokio::test]
async fn finishing_with_another_plugins_account_ref_leaves_it_usable() {
    let settings = Settings {
        public_url: Some(PublicUrl::parse(PUBLIC).unwrap()),
        ..Settings::default()
    };
    let gateway = Gateway::start_with_plugins(
        settings,
        PluginRegistry::new()
            .with_all(jian_plugin_echo::plugins())
            .with(std::sync::Arc::new(Other)),
    )
    .await;
    let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
    let side = &tenants.a;
    let account_ref = begin(&gateway, side, "ops").await;

    let (status, _) = post(
        &gateway,
        "/v1/plugins/other/connect/finish",
        &side.owner_token,
        json!({ "accountRef": account_ref }),
    )
    .await;
    assert_eq!(status, 404);
    assert_eq!(accounts(&gateway, side).await, 0);

    let (status, _) = post(
        &gateway,
        "/v1/plugins/echo/connect/finish",
        &side.owner_token,
        json!({ "accountRef": account_ref }),
    )
    .await;
    assert_eq!(status, 201);
    gateway.stop().await;
}

#[tokio::test]
async fn without_a_public_url_the_refusal_says_how_to_set_one() {
    let gateway = Gateway::start_with_plugins(
        Settings::default(),
        PluginRegistry::new().with_all(jian_plugin_echo::plugins()),
    )
    .await;
    let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
    let (status, body) = post(
        &gateway,
        "/v1/plugins/echo/connect",
        &tenants.a.owner_token,
        json!({ "name": "ops", "returnTo": "https://jian.example.com/settings" }),
    )
    .await;
    assert_eq!(status, 400);
    assert!(
        body["message"].to_string().contains("JIAN_PUBLIC_URL"),
        "{body}"
    );
    gateway.stop().await;
}

#[tokio::test]
async fn an_agent_scoped_connect_creates_the_account_with_that_scope_only() {
    let (gateway, tenants) = start_gateway().await;
    let side = &tenants.a;
    let (status, agent) = post(
        &gateway,
        "/v1/agents",
        &side.owner_token,
        json!({ "name": "pear" }),
    )
    .await;
    assert_eq!(status, 201, "{agent}");
    let agent = agent["id"].as_str().unwrap();

    let (status, started) = post(
        &gateway,
        "/v1/plugins/echo/connect",
        &side.owner_token,
        json!({ "name": "ops", "returnTo": format!("{PUBLIC}/settings/connect"),
                "scope": { "type": "agents", "agents": [agent] } }),
    )
    .await;
    assert_eq!(status, 200, "{started}");
    // Nothing exists between start and finish, so nothing is shared with every agent meanwhile.
    assert_eq!(accounts(&gateway, side).await, 0);

    let (status, account) = post(
        &gateway,
        "/v1/plugins/echo/connect/finish",
        &side.owner_token,
        json!({ "accountRef": started["accountRef"] }),
    )
    .await;
    assert_eq!(status, 201, "{account}");
    assert_eq!(
        account["scope"],
        json!({ "type": "agents", "agents": [agent] })
    );

    // Without a scope the account is for every agent; an agent that does not exist is refused
    // and makes nothing.
    let shared = begin(&gateway, side, "all").await;
    let (_, account) = post(
        &gateway,
        "/v1/plugins/echo/connect/finish",
        &side.owner_token,
        json!({ "accountRef": shared }),
    )
    .await;
    assert_eq!(account["scope"], json!({ "type": "shared" }));
    let (_, started) = post(
        &gateway,
        "/v1/plugins/echo/connect",
        &side.owner_token,
        json!({ "name": "ghost", "returnTo": format!("{PUBLIC}/settings/connect"),
                "scope": { "type": "agents", "agents": ["agt_nobody"] } }),
    )
    .await;
    let (status, _) = post(
        &gateway,
        "/v1/plugins/echo/connect/finish",
        &side.owner_token,
        json!({ "accountRef": started["accountRef"] }),
    )
    .await;
    assert_eq!(status, 400);
    assert_eq!(accounts(&gateway, side).await, 2);
    gateway.stop().await;
}
