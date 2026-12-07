//! Finding a plugin's tool by the words the plugin declares for it, in a run with the real
//! server, the real GitHub and Linear tool definitions and a scripted model: the runtime keeps no
//! synonyms, so "pr" and "ticket" find what they find because the plugins say so.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_core::{MessagePart, MessageParts, ProviderKind, ThreadKind};
use jian_llm::{EventStream, LlmError, Provider, Request};
use jian_plugin_api::{
    AccountRef, Permission, Plugin, PluginRegistry, Readiness, ToolDef, ToolError,
};
use jian_server::{
    AgentRunner, JobContext, JobHandler, MemoryEventBus, Model, ModelSource, Plugins, RUN_KIND,
};
use jian_store::{
    AgentModel, ConnectorScope, Database, DatabaseSource, NewAgent, NewConnectorAccount, NewJob,
    NewMessage, NewThread, RunOrigin, TenantCtx, Window,
};
use jian_testkit::{FakeExecutor, FakeMachineScript, FakeProvider, TestDb, TwoTenants, call, say};
use serde_json::{Value, json};

/// A real plugin whose account needs no service to answer before its tools are offered: its
/// tools are the plugin's own, which is what is searched.
struct Ready(Arc<dyn Plugin>);

impl Plugin for Ready {
    fn id(&self) -> &'static str {
        self.0.id()
    }

    fn name(&self) -> &'static str {
        self.0.name()
    }

    fn kinds(&self) -> &'static [&'static str] {
        self.0.kinds()
    }

    fn permissions(&self) -> &'static [Permission] {
        self.0.permissions()
    }

    fn unique_account_names(&self) -> bool {
        self.0.unique_account_names()
    }

    fn tools(&self, account: &AccountRef) -> Vec<ToolDef> {
        self.0.tools(account)
    }

    fn readiness(&self, _account: &AccountRef) -> Readiness {
        Readiness::Ready
    }

    fn call<'a>(
        &'a self,
        _ctx: &'a jian_plugin_api::AccountContext<'a>,
        _tool: &'a str,
        _input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async { Err(ToolError("not called here".to_owned())) })
    }
}

struct Shared(Arc<FakeProvider>);

impl Provider for Shared {
    fn stream<'a>(&'a self, request: &'a Request) -> BoxFuture<'a, Result<EventStream, LlmError>> {
        self.0.stream(request)
    }

    fn list_models(&self) -> BoxFuture<'_, Result<Vec<jian_core::ModelInfo>, LlmError>> {
        self.0.list_models()
    }
}

struct Source(Arc<FakeProvider>);

impl ModelSource for Source {
    fn model_for(
        &self,
        tenant: &TenantCtx,
        _chosen: Option<AgentModel>,
    ) -> BoxFuture<'_, Option<Model>> {
        self.model(tenant)
    }

    fn model(&self, _tenant: &TenantCtx) -> BoxFuture<'_, Option<Model>> {
        let provider: Arc<dyn Provider> = Arc::new(Shared(self.0.clone()));
        Box::pin(async move {
            Some(Model {
                provider,
                kind: ProviderKind::Anthropic,
                model: "fake".to_owned(),
                context_window: 100_000,
                max_output: 8_192,
                effort: None,
                fast: false,
                price: None,
                tools: true,
                images: true,
            })
        })
    }
}

#[tokio::test]
async fn a_word_a_plugin_declares_finds_its_tool_in_a_run() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let agent = test
        .db
        .create_agent(
            &side.ctx,
            &NewAgent {
                name: "pear".to_owned(),
                description: String::new(),
                role: None,
                instructions: String::new(),
                avatar: None,
            },
        )
        .await
        .unwrap()
        .id;
    let thread = test
        .db
        .create_thread(
            &side.ctx,
            &NewThread {
                kind: ThreadKind::Dm,
                title: None,
                agents: vec![agent.clone()],
            },
        )
        .await
        .unwrap()
        .unwrap()
        .id;
    for (plugin, kind, config) in [
        (
            "github",
            "installation",
            json!({ "externalId": "2", "installationId": 2, "login": "acme" }),
        ),
        ("linear", "workspace", json!({ "externalId": "org1" })),
    ] {
        test.db
            .create_connector_account(
                &side.ctx,
                &NewConnectorAccount {
                    unique_name: false,
                    plugin: plugin.to_owned(),
                    kind: kind.to_owned(),
                    name: "Acme".to_owned(),
                    scope: ConnectorScope::Shared,
                    config,
                },
                None,
            )
            .await
            .unwrap();
    }
    let seq = test
        .db
        .post_message(
            &side.ctx,
            &thread,
            NewMessage {
                parts: MessageParts::text("hello").unwrap(),
                reply_to: None,
                client_key: None,
            },
        )
        .await
        .unwrap()
        .unwrap()
        .message
        .seq;
    let (run, _) = test
        .db
        .start_run(&side.ctx, &thread, &agent, seq, RunOrigin::Message)
        .await
        .unwrap();
    let provider = FakeProvider::new(vec![
        // Words no tool says, only a plugin declares: they find nothing without the declaration.
        call("c1", "find_tools", json!({ "queries": ["tickets"] })),
        call(
            "c2",
            "find_tools",
            json!({ "queries": ["create a ticket"] }),
        ),
        call("c3", "find_tools", json!({ "queries": ["merge a pr"] })),
        call("c4", "find_tools", json!({ "queries": ["prs"] })),
        say("done"),
    ]);
    let real = jian_plugin_github::plugins()
        .into_iter()
        .chain(jian_plugin_linear::plugins());
    let registry = PluginRegistry::new()
        .with_all(real.map(|plugin| Arc::new(Ready(plugin)) as Arc<dyn Plugin>));
    let runner = AgentRunner::new(
        Arc::new(Source(provider.clone())),
        FakeExecutor::new(FakeMachineScript::default()),
        Arc::new(MemoryEventBus::new()),
    )
    .with_plugin_set(Plugins::in_edition(registry, true));
    let job = test
        .db
        .enqueue_job(&side.ctx, NewJob::new(RUN_KIND, json!({ "runId": run.id })))
        .await
        .unwrap()
        .job;
    let db = Database::open(DatabaseSource::External(test.url.clone()))
        .await
        .unwrap()
        .with_master_keys(jian_testkit::master_keys());
    runner
        .handle(JobContext {
            job,
            tenant: side.ctx.clone(),
            db: Arc::new(db),
        })
        .await
        .unwrap();

    let page = test
        .db
        .list_messages(&side.ctx, &thread, Window::Latest, 100)
        .await
        .unwrap()
        .unwrap();
    let found: Vec<String> = page
        .items
        .iter()
        .flat_map(|message| message.parts.iter())
        .filter_map(|part| match part {
            MessagePart::ToolResult { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(found.len(), 4, "{found:?}");
    let has = |at: usize, tool: &str| {
        assert!(found[at].contains(tool), "{tool} not in: {}", found[at]);
    };
    // GitHub's was loaded by the first, for the word alone.
    has(0, "github__acme__create_issue");
    has(0, "linear__acme__assign");
    has(1, "linear__acme__create_issue");
    has(2, "github__acme__merge_pull");
    has(3, "github__acme__list_pulls");
    test.stop().await;
}
