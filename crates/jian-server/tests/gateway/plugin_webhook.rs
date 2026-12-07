//! Plugin webhooks through the gateway: a verified delivery becomes one `plugin.webhook` job per
//! account that matches, a repeat becomes nothing, the job runs as the tenant it was made for, and
//! the raw body does not outlive it. The gateway knows no provider: a stub plugin stands in.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountRef, AgentEvent, Permission, Plugin, PluginRegistry, ToolDef, ToolError,
    WebhookRequest,
};
use jian_server::{
    DeliverError, Delivery, JobRegistry, PLUGIN_WEBHOOK_KIND, PluginWebhookHandler, Plugins,
    deliver,
};
use jian_store::{
    AgentId, ConnectorAccount, ConnectorAccountState, ConnectorScope, NewAgent, NewConnectorAccount,
};
use jian_testkit::Side;
use serde_json::{Value, json};

use super::support::{Gateway, start, stop};

/// What the stub heard: the account it ran for and the headers it was given.
type Heard = Arc<Mutex<Vec<(String, Vec<(String, String)>)>>>;

struct Stub {
    heard: Heard,
}

impl Plugin for Stub {
    fn id(&self) -> &'static str {
        "stub"
    }
    fn name(&self) -> &'static str {
        "Stub"
    }
    fn kinds(&self) -> &'static [&'static str] {
        &["token"]
    }
    fn permissions(&self) -> &'static [Permission] {
        &[Permission::Events]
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
    fn handle<'a>(
        &'a self,
        ctx: &'a AccountContext<'a>,
        request: &'a WebhookRequest,
    ) -> BoxFuture<'a, Result<(), ToolError>> {
        Box::pin(async move {
            if String::from_utf8_lossy(&request.body).contains("boom") {
                return Err(ToolError::new("the stub was asked to fail"));
            }
            let account = ctx.account().id.as_str().to_owned();
            self.heard
                .lock()
                .unwrap()
                .push((account.clone(), request.headers.clone()));
            ctx.emit(AgentEvent {
                kind: "ping".to_owned(),
                payload: json!({ "account": account }),
                key: None,
                item: None,
                agent: None,
            })
            .await?;
            Ok(())
        })
    }
    fn external_id(&self, request: &WebhookRequest) -> Option<String> {
        let body: Value = serde_json::from_slice(&request.body).ok()?;
        body["install"].as_str().map(str::to_owned)
    }
    fn delivery_id(&self, request: &WebhookRequest) -> Option<String> {
        header(&request.headers, "x-stub-delivery")
    }
}

fn header(headers: &[(String, String)], name: &str) -> Option<String> {
    headers
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.clone())
}

fn stub() -> (Plugins, Heard) {
    let heard = Heard::default();
    let registry = PluginRegistry::new().with(Arc::new(Stub {
        heard: heard.clone(),
    }));
    (Plugins::new(registry), heard)
}

fn handlers(plugins: &Plugins) -> JobRegistry {
    JobRegistry::new().register(
        PLUGIN_WEBHOOK_KIND,
        Arc::new(PluginWebhookHandler::new(plugins.clone())),
    )
}

async fn account(gateway: &Gateway, side: &Side, external_id: &str) -> ConnectorAccount {
    gateway
        .db
        .create_connector_account(
            &side.ctx,
            &NewConnectorAccount {
                unique_name: false,
                plugin: "stub".to_owned(),
                kind: "token".to_owned(),
                name: format!("stub {external_id}"),
                scope: ConnectorScope::Shared,
                config: json!({ "externalId": external_id }),
            },
            None,
        )
        .await
        .unwrap()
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

fn delivery(delivery_id: &str, install: &str) -> Delivery {
    Delivery {
        plugin: "stub".to_owned(),
        headers: vec![
            ("content-type".to_owned(), "application/json".to_owned()),
            ("x-stub-delivery".to_owned(), delivery_id.to_owned()),
        ],
        body: json!({ "install": install }).to_string().into_bytes(),
    }
}

/// The accounts the queued jobs are for, as their payloads name them.
async fn queued_accounts(gateway: &Gateway) -> Vec<String> {
    let mut accounts: Vec<String> = jian_testkit::job_rows(&gateway.url, PLUGIN_WEBHOOK_KIND)
        .await
        .into_iter()
        .map(|(_, _, payload)| {
            let payload: Value = serde_json::from_str(&payload).unwrap();
            payload["account"].as_str().unwrap().to_owned()
        })
        .collect();
    accounts.sort();
    accounts
}

async fn until_states(gateway: &Gateway, state: &str, count: usize) {
    let until = Instant::now() + Duration::from_secs(15);
    loop {
        let rows = jian_testkit::job_rows(&gateway.url, PLUGIN_WEBHOOK_KIND).await;
        if rows.iter().filter(|(s, _, _)| s == state).count() == count {
            return;
        }
        assert!(Instant::now() < until, "the jobs never became {state}");
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
}

async fn inbox(gateway: &Gateway, side: &Side, agent: &AgentId) -> Vec<jian_store::AgentEvent> {
    gateway
        .db
        .pending_events(&side.ctx, agent, i64::MAX, 100)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_delivery_queues_one_job_per_matching_account() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (plugins, _) = stub();
    let side = &tenants.a;
    let first = account(&gateway, side, "42").await;
    let second = account(&gateway, side, "42").await;
    let _other = account(&gateway, side, "43").await;

    let done = deliver(&plugins, &gateway.db, &side.id, delivery("d-1", "42"))
        .await
        .unwrap();
    assert_eq!(done.queued, 2);
    let mut expected = vec![first.id.to_string(), second.id.to_string()];
    expected.sort();
    assert_eq!(queued_accounts(&gateway).await, expected);
    gateway.stop().await;
}

#[tokio::test]
async fn redelivery_queues_nothing_new() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (plugins, _) = stub();
    let side = &tenants.a;
    account(&gateway, side, "42").await;
    account(&gateway, side, "42").await;

    let first = deliver(&plugins, &gateway.db, &side.id, delivery("d-1", "42"))
        .await
        .unwrap();
    let again = deliver(&plugins, &gateway.db, &side.id, delivery("d-1", "42"))
        .await
        .unwrap();
    assert_eq!((first.queued, again.queued), (2, 0));
    assert_eq!(queued_accounts(&gateway).await.len(), 2);
    // Another delivery is another job.
    let next = deliver(&plugins, &gateway.db, &side.id, delivery("d-2", "42"))
        .await
        .unwrap();
    assert_eq!(next.queued, 2);
    assert_eq!(queued_accounts(&gateway).await.len(), 4);
    gateway.stop().await;
}

#[tokio::test]
async fn a_delivery_for_no_account_queues_nothing() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (plugins, _) = stub();
    account(&gateway, &tenants.a, "42").await;

    let done = deliver(
        &plugins,
        &gateway.db,
        &tenants.a.id,
        delivery("d-1", "unbound"),
    )
    .await
    .unwrap();
    assert_eq!(done.queued, 0);
    assert!(queued_accounts(&gateway).await.is_empty());
    gateway.stop().await;
}

#[tokio::test]
async fn a_delivery_reaches_only_its_own_tenant() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (plugins, _) = stub();
    // Both tenants hold an account for the same external id.
    let theirs = account(&gateway, &tenants.a, "42").await;
    let ours = account(&gateway, &tenants.b, "42").await;

    let done = deliver(&plugins, &gateway.db, &tenants.a.id, delivery("d-1", "42"))
        .await
        .unwrap();
    assert_eq!(done.queued, 1);
    assert_eq!(queued_accounts(&gateway).await, [theirs.id.to_string()]);

    // The same delivery id for the other tenant is its own job, for its own account.
    let done = deliver(&plugins, &gateway.db, &tenants.b.id, delivery("d-1", "42"))
        .await
        .unwrap();
    assert_eq!(done.queued, 1);
    let mut both = vec![theirs.id.to_string(), ours.id.to_string()];
    both.sort();
    assert_eq!(queued_accounts(&gateway).await, both);
    gateway.stop().await;
}

#[tokio::test]
async fn a_suspended_account_takes_no_delivery_and_a_queued_one_does_nothing() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (plugins, heard) = stub();
    let side = &tenants.a;
    let held = account(&gateway, side, "42").await;
    let suspend = |state| {
        let (db, ctx, id) = (&gateway.db, &side.ctx, &held.id);
        async move {
            assert!(
                db.set_connector_account_state(ctx, id, state)
                    .await
                    .unwrap()
            );
        }
    };

    suspend(ConnectorAccountState::Suspended).await;
    let done = deliver(&plugins, &gateway.db, &side.id, delivery("d-1", "42"))
        .await
        .unwrap();
    assert_eq!(done.queued, 0);

    // Queued while it worked, suspended before the job ran: the plugin hears nothing.
    suspend(ConnectorAccountState::Active).await;
    let done = deliver(&plugins, &gateway.db, &side.id, delivery("d-2", "42"))
        .await
        .unwrap();
    assert_eq!(done.queued, 1);
    suspend(ConnectorAccountState::Suspended).await;
    let runner = gateway.run_jobs(handlers(&plugins)).await;
    until_states(&gateway, "done", 1).await;
    assert!(heard.lock().unwrap().is_empty());

    // Lifted: the next delivery reaches it.
    suspend(ConnectorAccountState::Active).await;
    deliver(&plugins, &gateway.db, &side.id, delivery("d-3", "42"))
        .await
        .unwrap();
    until_states(&gateway, "done", 2).await;
    assert_eq!(heard.lock().unwrap().len(), 1);
    stop(gateway, runner).await;
}

#[tokio::test]
async fn a_job_runs_as_its_own_tenant() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (plugins, heard) = stub();
    let (a, b) = (&tenants.a, &tenants.b);
    let theirs = account(&gateway, a, "42").await;
    account(&gateway, b, "42").await;
    let (agent_a, agent_b) = (agent(&gateway, a).await, agent(&gateway, b).await);
    let runner = gateway.run_jobs(handlers(&plugins)).await;

    deliver(&plugins, &gateway.db, &a.id, delivery("d-1", "42"))
        .await
        .unwrap();
    until_states(&gateway, "done", 1).await;

    let heard = heard.lock().unwrap().clone();
    assert_eq!(heard.len(), 1);
    assert_eq!(heard[0].0, theirs.id.as_str());
    let events = inbox(&gateway, a, &agent_a).await;
    assert_eq!(events.len(), 1, "{events:?}");
    assert_eq!(events[0].kind, "plugin.stub.ping");
    assert!(inbox(&gateway, b, &agent_b).await.is_empty());
    stop(gateway, runner).await;
}

#[tokio::test]
async fn a_body_over_five_mib_is_refused_and_one_at_the_limit_is_carried_whole() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (plugins, _) = stub();
    let side = &tenants.a;
    account(&gateway, side, "42").await;

    let mut at_limit = delivery("d-1", "42");
    at_limit.body.resize(5 * 1024 * 1024, b' ');
    let done = deliver(&plugins, &gateway.db, &side.id, at_limit)
        .await
        .unwrap();
    assert_eq!(done.queued, 1);
    // Waiting in the queue, it holds the delivery whole.
    let rows = jian_testkit::job_rows(&gateway.url, PLUGIN_WEBHOOK_KIND).await;
    let payload: Value = serde_json::from_str(&rows[0].2).unwrap();
    assert_eq!(
        payload["body"].as_str().unwrap().len(),
        5 * 1024 * 1024 / 3 * 4 + 4
    );

    let mut over = delivery("d-2", "42");
    over.body.resize(5 * 1024 * 1024 + 1, b' ');
    let refused = deliver(&plugins, &gateway.db, &side.id, over).await;
    assert!(
        matches!(refused, Err(DeliverError::TooLarge)),
        "{refused:?}"
    );
    assert_eq!(queued_accounts(&gateway).await.len(), 1);
    gateway.stop().await;
}

#[tokio::test]
async fn a_delivery_that_names_no_plugin_here_or_no_delivery_or_no_tenant_is_refused() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (plugins, _) = stub();
    let side = &tenants.a;
    account(&gateway, side, "42").await;

    let mut unknown = delivery("d-1", "42");
    unknown.plugin = "nothing".to_owned();
    let refused = deliver(&plugins, &gateway.db, &side.id, unknown).await;
    assert!(
        matches!(refused, Err(DeliverError::UnknownPlugin)),
        "{refused:?}"
    );

    let mut unnumbered = delivery("d-1", "42");
    unnumbered
        .headers
        .retain(|(name, _)| name != "x-stub-delivery");
    let refused = deliver(&plugins, &gateway.db, &side.id, unnumbered).await;
    assert!(
        matches!(refused, Err(DeliverError::NoDeliveryId)),
        "{refused:?}"
    );

    let nobody = jian_store::TenantId::parse("nosuchtenant").unwrap();
    let refused = deliver(&plugins, &gateway.db, &nobody, delivery("d-1", "42")).await;
    assert!(
        matches!(refused, Err(DeliverError::UnknownTenant)),
        "{refused:?}"
    );
    assert!(queued_accounts(&gateway).await.is_empty());
    gateway.stop().await;
}

#[tokio::test]
async fn the_plugin_gets_the_provider_headers_and_never_a_credential() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (plugins, heard) = stub();
    let side = &tenants.a;
    account(&gateway, side, "42").await;
    agent(&gateway, side).await;
    let runner = gateway.run_jobs(handlers(&plugins)).await;

    let mut request = delivery("d-1", "42");
    for (name, value) in [
        ("Authorization", "Bearer sk-live-secret"),
        ("Cookie", "session=secret"),
        ("X-Stub-Signature-256", "sha256=abc"),
        ("X-Api-Key", "key"),
        ("X-Stub-Event", "ping"),
        ("Accept-Encoding", "gzip"),
    ] {
        request.headers.push((name.to_owned(), value.to_owned()));
    }
    deliver(&plugins, &gateway.db, &side.id, request)
        .await
        .unwrap();
    until_states(&gateway, "done", 1).await;

    let heard = heard.lock().unwrap().clone();
    let mut names: Vec<&str> = heard[0].1.iter().map(|(name, _)| name.as_str()).collect();
    names.sort_unstable();
    assert_eq!(names, ["content-type", "x-stub-delivery", "x-stub-event"]);
    stop(gateway, runner).await;
}

#[tokio::test]
async fn a_finished_job_keeps_its_key_and_ids_but_not_the_body() {
    let (gateway, tenants) = start(jian_server::Settings::default()).await;
    let (plugins, _) = stub();
    let side = &tenants.a;
    account(&gateway, side, "42").await;
    agent(&gateway, side).await;
    let runner = gateway.run_jobs(handlers(&plugins)).await;

    // One that works, and one the plugin always fails until the queue gives up on it.
    deliver(&plugins, &gateway.db, &side.id, delivery("d-ok", "42"))
        .await
        .unwrap();
    let mut failing = delivery("d-bad", "42");
    failing.body = br#"{"install":"42","note":"boom"}"#.to_vec();
    deliver(&plugins, &gateway.db, &side.id, failing)
        .await
        .unwrap();
    until_states(&gateway, "done", 1).await;
    until_states(&gateway, "dead", 1).await;

    for (state, _, payload) in jian_testkit::job_rows(&gateway.url, PLUGIN_WEBHOOK_KIND).await {
        let payload: Value = serde_json::from_str(&payload).unwrap();
        assert!(payload.get("body").is_none(), "{state}: {payload}");
        assert!(payload.get("headers").is_none(), "{state}: {payload}");
        assert_eq!(payload["plugin"], "stub", "{state}");
    }
    // The key survives, so a late redelivery still queues nothing.
    let again = deliver(&plugins, &gateway.db, &side.id, delivery("d-ok", "42"))
        .await
        .unwrap();
    assert_eq!(again.queued, 0);
    stop(gateway, runner).await;
}
