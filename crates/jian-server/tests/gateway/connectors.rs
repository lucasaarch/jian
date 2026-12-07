//! Connector accounts through the gateway: who sees one, who changes one, that a hidden account
//! is a 404, that the other tenant reaches none, and that no body carries the secret.

use std::time::Duration;

use jian_store::secrets::Secret;
use jian_store::{AgentId, ConnectorAccount, ConnectorScope, NewAgent, NewConnectorAccount};
use jian_testkit::Side;
use serde_json::{Value, json};

use super::support::start;
use super::support::{Gateway, http_request};

const TOKEN: &str = "synthetic_owner_token_for_tests";

async fn call(
    gateway: &Gateway,
    method: &str,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> (u16, Value) {
    // A request counts against the address's attempts, and the clock is the test's.
    gateway.clock.advance(Duration::from_secs(1));
    let text = body.map(|b| b.to_string());
    let (status, answer) =
        http_request(gateway.addr, method, path, Some(token), text.as_deref()).await;
    (status, serde_json::from_str(&answer).unwrap_or(Value::Null))
}

async fn agent(gateway: &Gateway, side: &Side) -> AgentId {
    gateway
        .db
        .create_agent(
            &side.ctx,
            &NewAgent {
                name: "bot".to_owned(),
                description: String::new(),
                role: None,
                instructions: String::new(),
                avatar: None,
            },
        )
        .await
        .unwrap()
        .id
}

async fn account(
    gateway: &Gateway,
    side: &Side,
    name: &str,
    scope: ConnectorScope,
) -> ConnectorAccount {
    gateway
        .db
        .create_connector_account(
            &side.ctx,
            &NewConnectorAccount {
                unique_name: false,
                plugin: "echo".to_owned(),
                kind: "token".to_owned(),
                name: name.to_owned(),
                scope,
                config: json!({ "workspace": "acme" }),
            },
            Some(&Secret::new(TOKEN)),
        )
        .await
        .unwrap()
}

fn names(list: &Value) -> Vec<String> {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["name"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn connector_accounts_of_the_other_tenant_are_out_of_reach() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    for (actor, victim) in tenants.crossings() {
        let theirs = account(&gateway, victim, "theirs", ConnectorScope::Shared).await;
        let id = theirs.id.to_string();
        let token = actor.session.as_str();

        let list = call(&gateway, "GET", "/v1/connector-accounts", token, None)
            .await
            .1;
        // (The actor made one called "theirs" itself when it was the victim: go by id.)
        assert!(!list.to_string().contains(&id), "{list}");
        // Naming theirs is the same 404 as naming one that never existed.
        let rename = Some(json!({ "name": "mine" }));
        for (method, body) in [("GET", None), ("PATCH", rename), ("DELETE", None)] {
            let path = format!("/v1/connector-accounts/{id}");
            let got = call(&gateway, method, &path, token, body.clone()).await;
            assert_eq!(got.0, 404, "{method}: {}", got.1);
            let never = "/v1/connector-accounts/cna_never";
            assert_eq!(got, call(&gateway, method, never, token, body).await);
        }
        // And it is still there for its own tenant, under its own name.
        let seen = call(
            &gateway,
            "GET",
            &format!("/v1/connector-accounts/{id}"),
            &victim.session,
            None,
        )
        .await;
        assert_eq!(seen.0, 200);
        assert_eq!(seen.1["name"], "theirs");
    }
}

#[tokio::test]
async fn whoever_is_signed_in_sees_and_changes_every_account_of_the_home() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let side = &tenants.a;
    let shared = account(&gateway, side, "shared", ConnectorScope::Shared).await;
    let open = agent(&gateway, side).await;
    account(
        &gateway,
        side,
        "open",
        ConnectorScope::Agents(vec![open.clone()]),
    )
    .await;
    let own = account(&gateway, side, "own", ConnectorScope::Shared).await;

    for session in [&side.owner_token, &side.session] {
        let list = call(&gateway, "GET", "/v1/connector-accounts", session, None)
            .await
            .1;
        assert_eq!(names(&list), ["shared", "open", "own"]);
    }

    let path = format!("/v1/connector-accounts/{}", shared.id);
    let only_open = json!({ "scope": { "type": "agents", "agents": [open.to_string()] } });
    let got = call(&gateway, "PATCH", &path, &side.session, Some(only_open)).await;
    assert_eq!(got.0, 200, "{}", got.1);
    assert_eq!(
        got.1["scope"],
        json!({ "type": "agents", "agents": [open.to_string()] })
    );

    let own_path = format!("/v1/connector-accounts/{}", own.id);
    let got = call(
        &gateway,
        "PATCH",
        &own_path,
        &side.session,
        Some(json!({ "name": "renamed" })),
    )
    .await;
    assert_eq!((got.0, got.1["name"].clone()), (200, json!("renamed")));
    assert_eq!(
        call(&gateway, "DELETE", &own_path, &side.session, None)
            .await
            .0,
        204
    );
    assert_eq!(
        call(&gateway, "GET", &own_path, &side.session, None)
            .await
            .0,
        404
    );
    // A scope that reaches no agent at all is refused: that is not what `shared` or a list means.
    let got = call(
        &gateway,
        "PATCH",
        &path,
        &side.session,
        Some(json!({ "scope": { "type": "agents", "agents": [] } })),
    )
    .await;
    assert_eq!(got.0, 400, "{}", got.1);
}

#[tokio::test]
async fn no_connector_account_body_carries_the_secret_or_the_settings() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let side = &tenants.a;
    let made = account(&gateway, side, "token", ConnectorScope::Shared).await;
    let path = format!("/v1/connector-accounts/{}", made.id);
    let mut seen = Vec::new();
    for (method, p, body) in [
        ("GET", "/v1/connector-accounts".to_owned(), None),
        ("GET", path.clone(), None),
        ("PATCH", path.clone(), Some(json!({ "name": "again" }))),
    ] {
        let (status, body) = call(&gateway, method, &p, &side.session, body).await;
        assert_eq!(status, 200);
        seen.push(body.to_string());
    }
    for body in seen {
        assert!(
            !body.contains(TOKEN) && !body.contains("acme") && !body.contains("config"),
            "{body}"
        );
    }
}

#[tokio::test]
async fn an_account_of_agents_says_which_workspace_account_it_replaces() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let side = &tenants.a;
    let shared = account(&gateway, side, "Docs", ConnectorScope::Shared).await;
    let wiki = account(&gateway, side, "Wiki", ConnectorScope::Shared).await;
    let open = agent(&gateway, side).await;
    let own = account(
        &gateway,
        side,
        "docs",
        ConnectorScope::Agents(vec![open.clone()]),
    )
    .await;
    let other = account(&gateway, side, "Notes", ConnectorScope::Agents(vec![open])).await;

    for session in [&side.owner_token, &side.session] {
        let list = call(&gateway, "GET", "/v1/connector-accounts", session, None)
            .await
            .1;
        let overrides: Vec<(String, Vec<String>)> = list["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|a| {
                let ids = a["overrides"].as_array().unwrap();
                (
                    a["name"].as_str().unwrap().to_owned(),
                    ids.iter().map(|i| i.as_str().unwrap().to_owned()).collect(),
                )
            })
            .collect();
        assert_eq!(
            overrides,
            [
                ("Docs".to_owned(), vec![]),
                ("Wiki".to_owned(), vec![]),
                ("docs".to_owned(), vec![shared.id.to_string()]),
                ("Notes".to_owned(), vec![]),
            ]
        );
    }
    let (status, one) = call(
        &gateway,
        "GET",
        &format!("/v1/connector-accounts/{}", own.id),
        &side.session,
        None,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(one["overrides"], json!([shared.id.to_string()]));
    let _ = (wiki, other);
}

#[tokio::test]
async fn an_account_bound_at_a_relay_that_is_down_or_absent_is_still_removed() {
    let key = || Secret::new("jrk_synthetic.key");
    // Nothing listens on port 1 of loopback: the unbind is refused at once.
    let down = jian_server::RelayConfig::new("http://127.0.0.1:1", key()).unwrap();
    let registry = || jian_plugin_api::PluginRegistry::new().with_all(jian_plugin_echo::plugins());
    for plugins in [
        jian_server::Plugins::new(registry())
            .with_relay(jian_server::RelayClient::new(std::sync::Arc::new(down))),
        jian_server::Plugins::new(registry()),
    ] {
        let gateway =
            Gateway::start_with_plugin_set(jian_server::Settings::default(), plugins).await;
        let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
        let side = &tenants.a;
        let bound = super::support::seed_account(
            &gateway,
            side,
            ("echo", "token", "bound"),
            json!({ "externalId": "inst-1" }),
            Some(TOKEN),
        )
        .await;
        let (status, body) = call(
            &gateway,
            "DELETE",
            &format!("/v1/connector-accounts/{}", bound.id),
            &side.owner_token,
            None,
        )
        .await;
        assert_eq!(status, 204, "{body}");
        let left = gateway.db.connector_account(&side.ctx, &bound.id).await;
        assert!(left.unwrap().is_none());
        let secret = gateway
            .db
            .connector_account_secret(&side.ctx, &bound.id)
            .await;
        assert!(secret.unwrap().is_none());
        gateway.stop().await;
    }
}

#[tokio::test]
async fn an_account_says_whether_its_service_suspended_it() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let side = &tenants.a;
    let held = account(&gateway, side, "ops", ConnectorScope::Shared).await;
    let path = format!("/v1/connector-accounts/{}", held.id);
    let (_, view) = call(&gateway, "GET", &path, &side.owner_token, None).await;
    assert_eq!(view["state"], "active");

    let suspended = jian_store::ConnectorAccountState::Suspended;
    let set = gateway
        .db
        .set_connector_account_state(&side.ctx, &held.id, suspended);
    assert!(set.await.unwrap());
    let (_, view) = call(&gateway, "GET", &path, &side.owner_token, None).await;
    assert_eq!(view["state"], "suspended");
    let (_, list) = call(
        &gateway,
        "GET",
        "/v1/connector-accounts",
        &side.owner_token,
        None,
    )
    .await;
    assert_eq!(list["items"][0]["state"], "suspended");
    gateway.stop().await;
}
