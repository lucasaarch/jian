//! The git token never reaches the model, in a run with the real server and the real GitHub
//! plugin: not in the output of a command that worked, nor in one that failed.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::Router;
use axum::http::StatusCode;
use axum::routing::post;
use base64::Engine;
use futures_util::future::BoxFuture;
use jian_core::{MessagePart, MessageParts, ProviderKind, ThreadKind};
use jian_llm::{EventStream, LlmError, Provider, Request};
use jian_server::{
    AgentRunner, JobContext, JobHandler, MemoryEventBus, Model, ModelSource, Plugins, RUN_KIND,
};
use jian_server_bin::plugins::builtin_plugins;
use jian_store::{
    AgentModel, ConnectorScope, Database, DatabaseSource, NewAgent, NewConnectorAccount, NewJob,
    NewMessage, NewThread, RunOrigin, TenantCtx, Window,
};
use jian_testkit::{FakeExecutor, FakeMachineScript, FakeProvider, TestDb, TwoTenants, call, say};
use serde_json::{Value, json};

const KEY: &str =
    include_str!("../../../crates/plugins/jian-plugin-github/tests/fixtures/app-key-pkcs1.pem");
const TOKEN: &str = "ghs_synthetic-printed-token";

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

/// A fake GitHub that gives `TOKEN` to whoever asks as the installation.
async fn fake_github() -> String {
    let app = Router::new().route(
        "/app/installations/{id}/access_tokens",
        post(|| async {
            (
                StatusCode::CREATED,
                axum::Json(json!({ "token": TOKEN, "expires_at": "2099-01-01T00:00:00Z" })),
            )
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await });
    base
}

struct Ran {
    results: Vec<(bool, String)>,
    asked_of_the_model: String,
}

/// One run of a fresh agent of a fresh workspace with an account of `plugin`, its machine a
/// `script`, the model calling `turns`.
async fn run(
    plugins: Plugins,
    account: (&str, &str, Value, Option<&str>),
    script: FakeMachineScript,
    turns: Vec<Vec<jian_testkit::Script>>,
) -> (Ran, Arc<FakeExecutor>) {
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
    let (plugin, kind, config, secret) = account;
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
            secret.map(jian_store::secrets::Secret::new).as_ref(),
        )
        .await
        .unwrap();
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
    let provider = FakeProvider::new(turns);
    let machine = FakeExecutor::new(script);
    let runner = AgentRunner::new(
        Arc::new(Source(provider.clone())),
        machine.clone(),
        Arc::new(MemoryEventBus::new()),
    )
    .with_plugin_set(plugins);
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
    let results = page
        .items
        .iter()
        .flat_map(|m| m.parts.iter())
        .filter_map(|part| match part {
            MessagePart::ToolResult { text, is_error, .. } => Some((*is_error, text.clone())),
            _ => None,
        })
        .collect();
    let ran = Ran {
        results,
        asked_of_the_model: format!("{:?}", provider.requests()),
    };
    test.stop().await;
    (ran, machine)
}

async fn github(
    script: FakeMachineScript,
    turns: Vec<Vec<jian_testkit::Script>>,
) -> (Ran, Arc<FakeExecutor>) {
    let base = fake_github().await;
    run(
        Plugins::in_edition(builtin_plugins(), true),
        (
            "github",
            "installation",
            json!({
                "appId": "12345", "installationId": 678, "login": "acme", "apiBase": base,
            }),
            Some(&json!({ "privateKey": KEY }).to_string()),
        ),
        script,
        turns,
    )
    .await
}

/// What the machine printed that holds the token in every form it takes.
fn printed() -> String {
    let encoded =
        base64::engine::general_purpose::STANDARD.encode(format!("x-access-token:{TOKEN}"));
    format!(
        "remote: token {TOKEN}\nAuthorization: basic {encoded}\nAUTHORIZATION: basic {encoded}\n\
         Cloning into 'fresh'..."
    )
}

fn never_the_token(text: &str) {
    let encoded =
        base64::engine::general_purpose::STANDARD.encode(format!("x-access-token:{TOKEN}"));
    for never in [TOKEN, encoded.as_str()] {
        assert!(!text.contains(never), "{never} in {text}");
    }
}

#[tokio::test]
async fn the_git_token_never_appears_in_tool_output() {
    let turns = || {
        vec![
            call(
                "c1",
                "github_git",
                json!({ "action": "clone", "repository": "acme/web", "path": "fresh" }),
            ),
            say("done"),
        ]
    };
    // A command that worked, and one that failed (git said it all before it exited).
    for fails in [false, true] {
        let script = FakeMachineScript {
            output: printed(),
            fails,
            ..FakeMachineScript::default()
        };
        let (ran, machine) = github(script, turns()).await;
        assert_eq!(ran.results.len(), 1, "{:?}", ran.results);
        let (is_error, text) = &ran.results[0];
        assert_eq!(*is_error, fails, "{text}");
        never_the_token(text);
        assert!(text.contains("[redacted]"), "{text}");
        assert!(text.contains("Cloning into"), "{text}");
        // Nor did the model read it anywhere in the run, nor does the command line hold it.
        never_the_token(&ran.asked_of_the_model);
        for command in machine.commands() {
            never_the_token(&command);
        }
        assert!(
            machine.commands()[0].starts_with("git "),
            "{:?}",
            machine.commands()
        );
    }
}
