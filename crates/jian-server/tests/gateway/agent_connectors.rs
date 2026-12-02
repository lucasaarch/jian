//! The connector accounts of one agent through the gateway: the workspace's accounts and those
//! made for the agent, switched off or limited to some tools for one agent alone, and out of reach
//! of the other tenant. A stub plugin whose tools come from its service stands in.

use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountRef, HostError, NewAccount, Permission, Plugin, PluginError,
    PluginRegistry, ToolDef, ToolError,
};
use serde_json::{Value, json};

use super::support::{Gateway, http_request, start_with_registry};

/// A plugin whose accounts are addresses and whose tools the service lists.
struct Catalog;

impl Plugin for Catalog {
    fn id(&self) -> &'static str {
        "catalog"
    }
    fn name(&self) -> &'static str {
        "Catalog"
    }
    fn kinds(&self) -> &'static [&'static str] {
        &["server"]
    }
    fn permissions(&self) -> &'static [Permission] {
        &[]
    }
    fn service_tools(&self) -> bool {
        true
    }
    fn new_account(&self, name: &str, settings: &Value) -> Result<NewAccount, PluginError> {
        let url = settings["url"].as_str().ok_or_else(|| {
            PluginError::Host(HostError::Refused("an address is needed".to_owned()))
        })?;
        Ok(NewAccount {
            name: name.to_owned(),
            kind: "server".to_owned(),
            config: json!({ "url": url }),
            secret: None,
        })
    }
    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        let def = |name, description: &str| ToolDef {
            name,
            description: description.to_owned(),
            input_schema: json!({ "type": "object" }),
            read_only: true,
            machine: false,
            keywords: &[],
        };
        vec![
            def("lookup", "Finds a page"),
            def("write", "Changes a page"),
        ]
    }
    fn call<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        _tool: &'a str,
        _input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async { Ok(String::new()) })
    }
}

async fn start(settings: jian_server::Settings) -> (Gateway, jian_testkit::TwoTenants) {
    start_with_registry(
        settings,
        PluginRegistry::new().with(std::sync::Arc::new(Catalog)),
    )
    .await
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

async fn add_server(gateway: &Gateway, token: &str, name: &str, own: Option<&str>) -> String {
    let mut body = json!({ "name": name, "settings": { "url": "http://catalog.test/api" } });
    if let Some(agent) = own {
        body["scope"] = json!({ "type": "agents", "agents": [agent] });
    }
    let made = call(
        gateway,
        "POST",
        "/v1/plugins/catalog/accounts",
        token,
        Some(body),
    )
    .await;
    assert_eq!(made.0, 201, "{}", made.1);
    made.1["id"].as_str().unwrap().to_owned()
}

/// `(name, enabled, tools, replacedBy)` of the agent's servers, as the list says them.
async fn agent_servers(
    gateway: &Gateway,
    token: &str,
    agent: &str,
) -> Vec<(String, bool, Value, Value)> {
    let path = format!("/v1/agents/{agent}/connectors?tools=service");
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

#[tokio::test]
async fn an_agent_switches_a_workspace_server_off_and_chooses_its_tools_alone() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let side = &tenants.a;
    let admin = side.session.as_str();
    let docs = add_server(&gateway, admin, "docs", None).await;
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
    let tools = format!("/v1/agents/{a}/connectors/{docs}/tools");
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
        &format!("/v1/agents/{a}/connectors/{docs}"),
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
    let path = format!("/v1/agents/{a}/connectors/{docs}");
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
        format!("/v1/agents/{a}/connectors/cna_never"),
        format!("/v1/agents/agt_never/connectors/{docs}"),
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

#[tokio::test]
async fn an_agents_own_server_takes_the_workspaces_place_until_it_is_switched_off() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let admin = tenants.a.session.as_str();
    add_server(&gateway, admin, "Docs", None).await;
    let (a, b) = (
        new_agent(&gateway, admin).await,
        new_agent(&gateway, admin).await,
    );
    let own = add_server(&gateway, admin, "docs", Some(&a)).await;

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
        &format!("/v1/agents/{a}/connectors/{own}"),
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
        &format!("/v1/agents/{b}/connectors/{own}"),
        admin,
        Some(json!({ "enabled": true })),
    )
    .await;
    assert_eq!(foreign.0, 404);
}

#[tokio::test]
async fn the_connectors_of_an_agent_of_the_other_tenant_are_out_of_reach() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    for (actor, victim) in tenants.crossings() {
        let agent = new_agent(&gateway, &victim.session).await;
        let theirs = gateway
            .db
            .create_connector_account(
                &victim.ctx,
                &jian_store::NewConnectorAccount {
                    unique_name: false,
                    plugin: "catalog".to_owned(),
                    kind: "server".to_owned(),
                    name: "theirs".to_owned(),
                    scope: jian_store::ConnectorScope::Shared,
                    config: json!({ "url": "http://catalog.test/api" }),
                },
                None,
            )
            .await
            .unwrap();
        let base = format!("/v1/agents/{agent}/connectors");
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
