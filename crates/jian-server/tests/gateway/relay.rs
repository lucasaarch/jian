//! A gateway started without a relay: it boots and serves, and a plugin's connect that needs the
//! relay is told so with a 503, never with a call that went anywhere.

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountRef, ConnectContext, ConnectStart, Permission, Plugin, PluginError,
    PluginRegistry, RelayCall, Started, ToolDef, ToolError,
};
use jian_server::{PublicUrl, Settings};
use serde_json::{Value, json};

use super::support::{Gateway, http_get, http_request};

const PUBLIC: &str = "https://jian.example.com";

/// A plugin whose sign-in goes through the relay, as a relay-mode provider's does.
struct Relayed;

impl Plugin for Relayed {
    fn id(&self) -> &'static str {
        "relayed"
    }
    fn name(&self) -> &'static str {
        "Relayed"
    }
    fn kinds(&self) -> &'static [&'static str] {
        &["oauth"]
    }
    fn permissions(&self) -> &'static [Permission] {
        &[Permission::Relay]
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
    fn connect_start<'a>(
        &'a self,
        ctx: &'a ConnectContext<'a>,
        request: ConnectStart,
    ) -> BoxFuture<'a, Result<Started, PluginError>> {
        Box::pin(async move {
            let answer = ctx
                .relay(RelayCall {
                    path: "/v1/connect/relayed/start".to_owned(),
                    body: json!({ "accountRef": request.account_ref, "returnTo": request.return_to }),
                })
                .await?;
            Ok(Started {
                open_url: answer["openUrl"].as_str().unwrap_or_default().to_owned(),
            })
        })
    }
}

#[tokio::test]
async fn connect_without_relay_config_is_503_not_configured_and_the_gateway_boots() {
    let settings = Settings {
        public_url: Some(PublicUrl::parse(PUBLIC).unwrap()),
        ..Settings::default()
    };
    let gateway = Gateway::start_with_plugins(
        settings,
        PluginRegistry::new().with(std::sync::Arc::new(Relayed)),
    )
    .await;
    let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
    let (status, _) = http_get(gateway.addr, "/health", None).await;
    assert_eq!(status, 200);

    let body = json!({ "name": "ops", "returnTo": format!("{PUBLIC}/settings/connect") });
    let (status, text) = http_request(
        gateway.addr,
        "POST",
        "/v1/plugins/relayed/connect",
        Some(&tenants.a.owner_token),
        Some(&body.to_string()),
    )
    .await;
    assert_eq!(status, 503, "{text}");
    let refusal: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(refusal["error"], "not_configured");
    assert_eq!(refusal["message"], "relay not configured");
    let accounts = gateway
        .db
        .list_connector_accounts(&tenants.a.ctx, None, 100)
        .await
        .unwrap();
    assert!(accounts.items.is_empty());
    gateway.stop().await;
}
