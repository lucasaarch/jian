//! What a run goes by without waiting for it to be read again: the models of an account and the
//! tools of an MCP server, each behind a service that stopped answering.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::State;
use axum::http::header;
use axum::response::{IntoResponse, Response};
use jian_core::{AccountMode, ProviderKind, Visibility};
use jian_llm::{HttpConfig, ModelCatalog};
use jian_plugin_api::PluginRegistry;
use jian_plugin_mcp::McpPlugin;
use jian_server::{AccountModels, LlmAccess, ModelSource, Plugins};
use jian_store::{
    AgentId, AgentModel, ConnectorAccountPatch, ConnectorScope, Database, DatabaseSource, NewAgent,
    NewConnectorAccount, NewProviderAccount, Viewer,
};
use jian_testkit::{Side, TestDatabase, TwoTenants};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

/// Far longer than anything here takes when it does not wait.
const HANG: Duration = Duration::from_secs(20);
const AT_ONCE: Duration = Duration::from_secs(3);

/// A service that lists models to a GET and speaks MCP to a POST, and may stop answering.
#[derive(Default)]
struct Service {
    models: Mutex<Vec<&'static str>>,
    hangs: AtomicBool,
    lists: AtomicUsize,
}

async fn answer(State(service): State<Arc<Service>>, body: String) -> Response {
    let message: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    let method = message["method"].as_str().unwrap_or("models");
    if matches!(method, "models" | "tools/list") {
        service.lists.fetch_add(1, Ordering::SeqCst);
        if service.hangs.load(Ordering::SeqCst) {
            tokio::time::sleep(HANG).await;
        }
    }
    let result = match method {
        "models" => {
            let models = service.models.lock().unwrap().clone();
            let data: Vec<Value> = models.iter().map(|id| json!({ "id": id })).collect();
            json!({ "data": data })
        }
        "initialize" => json!({ "jsonrpc": "2.0", "id": message["id"], "result":
            { "protocolVersion": "2025-06-18", "capabilities": {},
              "serverInfo": { "name": "fake", "version": "1" } } }),
        "tools/list" => json!({ "jsonrpc": "2.0", "id": message["id"], "result":
            { "tools": [{ "name": "search", "inputSchema": { "type": "object" } }] } }),
        _ => return axum::http::StatusCode::ACCEPTED.into_response(),
    };
    (
        [(header::CONTENT_TYPE, "application/json")],
        result.to_string(),
    )
        .into_response()
}

async fn serve() -> (Arc<Service>, String) {
    let service = Arc::new(Service::default());
    let app = Router::new().fallback(answer).with_state(service.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (service, url)
}

async fn eventually(what: &str, check: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !check() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

async fn world() -> (Arc<Database>, TestDatabase, TwoTenants) {
    let home = TestDatabase::create(env!("CARGO_TARGET_TMPDIR")).await;
    let db = Database::open(DatabaseSource::External(home.url.clone()))
        .await
        .unwrap()
        .with_master_keys(jian_testkit::master_keys());
    db.migrate().await.unwrap();
    let tenants = TwoTenants::seed(&db).await;
    (Arc::new(db), home, tenants)
}

fn admin(side: &Side) -> Viewer {
    Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    }
}

#[tokio::test]
async fn a_run_does_not_wait_for_a_vendor_to_list_its_models_again() {
    let (db, home, tenants) = world().await;
    let a = &tenants.a;
    let (service, url) = serve().await;
    service.models.lock().unwrap().push("first");
    let new = NewProviderAccount {
        provider: ProviderKind::OpenAiCompatible,
        mode: AccountMode::Api,
        label: "main".to_owned(),
        base_url: Some(url),
        key: None,
    };
    let account = db.create_provider_account(&a.ctx, &new).await.unwrap().id;
    db.activate_provider_account(&a.ctx, &account)
        .await
        .unwrap();
    let seconds = Arc::new(AtomicU64::new(0));
    let clock = seconds.clone();
    let http = HttpConfig {
        max_retries: 0,
        ..HttpConfig::default()
    };
    let llm = LlmAccess {
        catalog: ModelCatalog::with_clock(
            "http://127.0.0.1:9/models.json",
            http.clone(),
            Arc::new(move || Duration::from_secs(clock.load(Ordering::SeqCst))),
        ),
        http,
        ..LlmAccess::default()
    };
    let models = AccountModels::new(db.clone(), llm.clone());
    let chosen = |model: &str| {
        Some(AgentModel {
            account: account.clone(),
            model: model.to_owned(),
            effort: None,
            fast: false,
            compact_at: None,
        })
    };
    let first = models.model_for(&a.ctx, chosen("first")).await.unwrap();
    assert_eq!(first.model, "first");
    assert_eq!(service.lists.load(Ordering::SeqCst), 1);

    // Four hours later the vendor does not answer, and two runs begin.
    seconds.store(5 * 60 * 60, Ordering::SeqCst);
    service.hangs.store(true, Ordering::SeqCst);
    let began = Instant::now();
    for _ in 0..2 {
        let model = models.model_for(&a.ctx, chosen("first")).await.unwrap();
        assert_eq!(model.model, "first");
    }
    assert!(began.elapsed() < AT_ONCE, "{:?}", began.elapsed());
    // It is read again behind them, by one of the two.
    eventually("the list to be read again", || {
        service.lists.load(Ordering::SeqCst) == 2
    })
    .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(service.lists.load(Ordering::SeqCst), 2);

    // A model that came since is not in the old list, which is no reason to answer with another.
    service.hangs.store(false, Ordering::SeqCst);
    service.models.lock().unwrap().push("second");
    let model = models.model_for(&a.ctx, chosen("second")).await.unwrap();
    assert_eq!(model.model, "second");
    // The other workspace has none of it.
    assert!(models.model_for(&tenants.b.ctx, None).await.is_none());
    home.remove().await;
}

async fn bot(db: &Database, side: &Side) -> AgentId {
    let new = NewAgent {
        name: "pear".to_owned(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: None,
        visibility: Visibility::Workspace,
        viewers: Vec::new(),
    };
    db.create_agent(&side.ctx, &admin(side), &new)
        .await
        .unwrap()
        .id
}

#[tokio::test]
async fn a_run_does_not_wait_for_an_mcp_server_to_list_its_tools_again() {
    let (db, home, tenants) = world().await;
    let a = &tenants.a;
    let (service, url) = serve().await;
    let (reaches, other) = (bot(&db, a).await, bot(&db, a).await);
    let new = NewConnectorAccount {
        plugin: "mcp".to_owned(),
        kind: "server".to_owned(),
        name: "docs".to_owned(),
        scope: ConnectorScope::Shared,
        config: json!({ "transport": "http", "url": format!("{url}/mcp"), "auth": "none" }),
    };
    let account = db
        .create_connector_account(&a.ctx, &admin(a), &new, None)
        .await
        .unwrap();
    let closing = CancellationToken::new();
    // Every list is old as soon as it is read.
    let registry =
        PluginRegistry::new().with_all([Arc::new(McpPlugin::with_ttl(Duration::ZERO)) as Arc<_>]);
    let plugins = Plugins::in_edition(registry, true).refreshing(&db, closing.clone());
    let tools = async |agent: &AgentId| -> Vec<&'static str> {
        let tools = plugins.tools(&db, &a.ctx, agent).await;
        tools.iter().map(|tool| tool.name()).collect()
    };
    // There is no list: the first run waits for one.
    assert_eq!(tools(&reaches).await, ["mcp__docs__search"]);

    service.hangs.store(true, Ordering::SeqCst);
    let began = Instant::now();
    for _ in 0..3 {
        assert_eq!(tools(&reaches).await, ["mcp__docs__search"]);
    }
    assert!(began.elapsed() < AT_ONCE, "{:?}", began.elapsed());
    eventually("the list to be read again", || {
        service.lists.load(Ordering::SeqCst) == 2
    })
    .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(
        service.lists.load(Ordering::SeqCst),
        2,
        "one listing for the three"
    );

    // Who reaches the account is asked each time: an old list is nobody's but theirs.
    let narrow = ConnectorAccountPatch {
        scope: Some(ConnectorScope::Agents(vec![other.clone()])),
        ..ConnectorAccountPatch::default()
    };
    db.update_connector_account(&a.ctx, &admin(a), &account.id, &narrow)
        .await
        .unwrap()
        .unwrap();
    assert!(tools(&reaches).await.is_empty());
    assert_eq!(tools(&other).await, ["mcp__docs__search"]);
    let theirs = bot(&db, &tenants.b).await;
    let crossed = plugins.tools(&db, &tenants.b.ctx, &theirs).await;
    assert!(crossed.is_empty());

    // The gateway closes, and waits for nobody who was reading behind a run.
    assert!(Arc::strong_count(&db) > 1, "it is being read");
    closing.cancel();
    eventually("the readers to let go of the database", || {
        Arc::strong_count(&db) == 1
    })
    .await;
    home.remove().await;
}
