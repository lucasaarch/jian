//! An account its service suspended, through the gateway: the relay's word that the suspension
//! was lifted is a frame it does not send again, so checking the account asks the service anew and
//! revives it when the service takes it, and leaves it suspended when not. Meanwhile it names no
//! item and offers no tool.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountRef, ItemInfo, ItemRef, Permission, Plugin, PluginRegistry, ToolDef,
    ToolError,
};
use jian_store::{ConnectorAccount, ConnectorAccountState, ConnectorScope, NewConnectorAccount};
use jian_testkit::Side;
use serde_json::{Value, json};

use super::support::{Gateway, http_request, start_with_registry};

/// A plugin whose service lifts a suspension when the test says so. Its `prepare` always works,
/// as a token kept from before the suspension would: only `recheck` asks the service.
#[derive(Default)]
struct Lifted {
    lifts: AtomicBool,
}

impl Plugin for Lifted {
    fn id(&self) -> &'static str {
        "lifted"
    }
    fn name(&self) -> &'static str {
        "Lifted"
    }
    fn kinds(&self) -> &'static [&'static str] {
        &["installation"]
    }
    fn permissions(&self) -> &'static [Permission] {
        &[]
    }
    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        vec![ToolDef {
            name: "look",
            description: "Looks at something.".to_owned(),
            input_schema: json!({ "type": "object" }),
            read_only: true,
            machine: false,
            keywords: &[],
        }]
    }
    fn call<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _tool: &'a str,
        _input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async { Ok(String::new()) })
    }
    fn recheck<'a>(&'a self, _ctx: &'a AccountContext<'a>) -> BoxFuture<'a, Result<(), String>> {
        let lifts = self.lifts.load(Ordering::SeqCst);
        Box::pin(async move {
            if lifts {
                Ok(())
            } else {
                Err("the service still holds it suspended".to_owned())
            }
        })
    }
    fn item<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        item: ItemRef,
    ) -> BoxFuture<'a, Result<ItemInfo, ToolError>> {
        Box::pin(async move {
            Ok(ItemInfo {
                label: format!("item {}", item.id),
                url: "https://lifted.example.test/1".to_owned(),
            })
        })
    }
}

async fn start() -> (Gateway, jian_testkit::TwoTenants, Arc<Lifted>) {
    let plugin = Arc::new(Lifted::default());
    let registry = PluginRegistry::new().with(plugin.clone());
    let (gateway, tenants) = start_with_registry(jian_server::Settings::default(), registry).await;
    (gateway, tenants, plugin)
}

async fn call(
    gateway: &Gateway,
    method: &str,
    path: &str,
    side: &Side,
    body: Option<Value>,
) -> (u16, Value) {
    let text = body.map(|b| b.to_string());
    let (status, answer) = http_request(
        gateway.addr,
        method,
        path,
        Some(&side.owner_token),
        text.as_deref(),
    )
    .await;
    (status, serde_json::from_str(&answer).unwrap_or(Value::Null))
}

/// An agent of `side` and a suspended workspace account of the plugin.
async fn suspended(gateway: &Gateway, side: &Side) -> (String, ConnectorAccount) {
    let (status, agent) = call(
        gateway,
        "POST",
        "/v1/agents",
        side,
        Some(json!({ "name": "pear" })),
    )
    .await;
    assert_eq!(status, 201, "{agent}");
    let account = gateway
        .db
        .create_connector_account(
            &side.ctx,
            &NewConnectorAccount {
                unique_name: false,
                plugin: "lifted".to_owned(),
                kind: "installation".to_owned(),
                name: "acme".to_owned(),
                scope: ConnectorScope::Shared,
                config: json!({}),
            },
            None,
        )
        .await
        .unwrap();
    let set = gateway.db.set_connector_account_state(
        &side.ctx,
        &account.id,
        ConnectorAccountState::Suspended,
    );
    assert!(set.await.unwrap());
    (agent["id"].as_str().unwrap().to_owned(), account)
}

async fn state(
    gateway: &Gateway,
    side: &Side,
    account: &ConnectorAccount,
) -> ConnectorAccountState {
    gateway
        .db
        .connector_account(&side.ctx, &account.id)
        .await
        .unwrap()
        .unwrap()
        .state
}

#[tokio::test]
async fn checking_a_suspended_account_revives_it_only_when_its_service_takes_it_again() {
    let (gateway, tenants, plugin) = start().await;
    let side = &tenants.a;
    let (agent, account) = suspended(&gateway, side).await;
    let tools = format!("/v1/agents/{agent}/connectors/{}/tools", account.id);

    // Still suspended at the service: the check says so and the account stays as it is.
    let (status, body) = call(&gateway, "GET", &tools, side, None).await;
    assert_eq!(status, 400, "{body}");
    assert!(body.to_string().contains("suspended"), "{body}");
    assert_eq!(
        state(&gateway, side, &account).await,
        ConnectorAccountState::Suspended
    );

    // Lifted, with no frame from the relay: the check finds out and revives it, though the call
    // that did so lists no tool of an account it read as suspended.
    plugin.lifts.store(true, Ordering::SeqCst);
    let (status, body) = call(&gateway, "GET", &tools, side, None).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["items"], json!([]));
    assert_eq!(
        state(&gateway, side, &account).await,
        ConnectorAccountState::Active
    );

    let (status, body) = call(&gateway, "GET", &tools, side, None).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["items"][0]["name"], "look");
    gateway.stop().await;
}

#[tokio::test]
async fn a_suspended_account_names_no_item() {
    let (gateway, tenants, _) = start().await;
    let side = &tenants.a;
    let (agent, account) = suspended(&gateway, side).await;
    let body = json!({
        "accountId": account.id.as_str(),
        "agentId": agent,
        "kind": "task",
        "id": "1",
    });
    let (status, answer) = call(
        &gateway,
        "POST",
        "/v1/plugins/lifted/threads",
        side,
        Some(body),
    )
    .await;
    assert_eq!(status, 400, "{answer}");
    assert!(answer.to_string().contains("suspended"), "{answer}");
    let threads = gateway
        .db
        .plugin_threads_of(&side.ctx, "lifted", &account.id, ("task", "1"))
        .await
        .unwrap();
    assert!(threads.is_empty());
    gateway.stop().await;
}
