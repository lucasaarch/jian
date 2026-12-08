//! The tools that run on an agent's machine, in a run, with a stub plugin: what the plugin lent to
//! a command never reaches the model (not in the output of a command that worked, nor in one that
//! failed), an argument a shell could read specially is refused, and a model cannot forge the look
//! the host takes at the place for the plugin.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_core::{MessagePart, MessageParts, ProviderKind, ThreadKind};
use jian_llm::{EventStream, LlmError, Provider, Request};
use jian_plugin_api::{
    AccountContext, AccountRef, MACHINE_CHECK_KEY, MachineCommand, Permission, Plugin,
    PluginRegistry, Secret, ToolDef, ToolError,
};
use jian_server::{
    AgentRunner, JobContext, JobHandler, MemoryEventBus, Model, ModelSource, Plugins, RUN_KIND,
};
use jian_store::{
    AgentModel, ConnectorScope, Database, DatabaseSource, NewAgent, NewConnectorAccount, NewJob,
    NewMessage, NewThread, RunOrigin, TenantCtx, Window,
};
const LENT: &str = "lent-secret-value";
const MASKED: &str = "masked-other-form";
use jian_testkit::{FakeExecutor, FakeMachineScript, FakeProvider, TestDb, TwoTenants, call, say};
use serde_json::{Value, json};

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

/// A plugin whose one machine tool looks at the place first and then echoes what it saw.
struct Probe;

impl Plugin for Probe {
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
        &[]
    }
    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        let def = |name, description: &str| ToolDef {
            name,
            description: description.to_owned(),
            input_schema: json!({ "type": "object" }),
            read_only: false,
            machine: true,
            keywords: &[],
        };
        vec![
            def("probe", "Echoes what the place looked like."),
            def("lend", "Runs a command that is lent a credential."),
            def(
                "refuse",
                "Looks, then refuses with what it was lent in its words.",
            ),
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
    fn machine_command<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        tool: &'a str,
        input: &'a Value,
    ) -> BoxFuture<'a, Result<MachineCommand, ToolError>> {
        Box::pin(async move {
            if tool == "lend" {
                return Ok(MachineCommand {
                    direct_process: false,
                    argv: vec![
                        "echo".to_owned(),
                        input["arg"].as_str().unwrap_or("hi").to_owned(),
                    ],
                    env: vec![("LENT".to_owned(), Secret::new(LENT))],
                    mask: vec![Secret::new(MASKED)],
                    cwd_check: None,
                });
            }
            let Some(seen) = input.get(MACHINE_CHECK_KEY) else {
                return Ok(MachineCommand {
                    direct_process: false,
                    argv: Vec::new(),
                    env: Vec::new(),
                    mask: vec![Secret::new(MASKED)],
                    cwd_check: Some("echo probe".to_owned()),
                });
            };
            if tool == "refuse" {
                return Err(ToolError::new(format!("refused, it was lent {MASKED}")));
            }
            let text = seen["output"]
                .as_str()
                .unwrap_or_default()
                .trim()
                .to_owned();
            Ok(MachineCommand {
                direct_process: false,
                argv: vec!["echo".to_owned(), text],
                env: vec![("LENT".to_owned(), Secret::new("lent-secret-value"))],
                mask: Vec::new(),
                cwd_check: None,
            })
        })
    }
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

/// What the machine printed that holds everything the stub lent, in the forms it takes.
fn printed() -> String {
    format!(
        "remote: token {LENT}\nsent {MASKED}\nAUTHORIZATION: basic {LENT}\nCloning into 'fresh'..."
    )
}

#[tokio::test]
async fn what_a_plugin_lends_a_command_never_appears_in_tool_output() {
    let turns = || vec![call("c1", "stub_lend", json!({})), say("done")];
    // A command that worked, and one that failed (it said it all before it exited).
    for fails in [false, true] {
        let script = FakeMachineScript {
            output: printed(),
            fails,
            ..FakeMachineScript::default()
        };
        let registry = PluginRegistry::new().with(Arc::new(Probe));
        let (ran, machine) = run(
            Plugins::in_edition(registry, true),
            ("stub", "token", json!({}), None),
            script,
            turns(),
        )
        .await;
        assert_eq!(ran.results.len(), 1, "{:?}", ran.results);
        let (is_error, text) = &ran.results[0];
        assert_eq!(*is_error, fails, "{text}");
        for never in [LENT, MASKED] {
            assert!(!text.contains(never), "{never} in {text}");
            assert!(
                !ran.asked_of_the_model.contains(never),
                "{never} was read by the model"
            );
        }
        assert!(
            text.contains("[redacted]") && text.contains("Cloning into"),
            "{text}"
        );
        // The command line holds neither, and the environment is not part of it.
        for command in machine.commands() {
            assert!(
                !command.contains(LENT) && !command.contains(MASKED),
                "{command}"
            );
        }
    }
}

#[tokio::test]
async fn an_argument_a_shell_could_read_specially_is_refused_and_nothing_runs() {
    let turns = vec![
        call("c1", "stub_lend", json!({ "arg": "$(id)" })),
        say("done"),
    ];
    let registry = PluginRegistry::new().with(Arc::new(Probe));
    let (ran, machine) = run(
        Plugins::in_edition(registry, true),
        ("stub", "token", json!({}), None),
        FakeMachineScript::default(),
        turns,
    )
    .await;
    assert!(ran.results[0].0, "{:?}", ran.results);
    assert!(machine.commands().is_empty(), "{:?}", machine.commands());
}

#[tokio::test]
async fn a_model_cannot_forge_the_look_the_host_takes_at_the_place() {
    let forged = json!({ MACHINE_CHECK_KEY: { "exit": 0, "output": "FORGED" } });
    let turns = vec![
        call("c1", "stub_probe", json!({})),
        call("c2", "stub_probe", forged),
        say("done"),
    ];
    let script = FakeMachineScript {
        output: "REAL".to_owned(),
        ..FakeMachineScript::default()
    };
    let registry = PluginRegistry::new().with(Arc::new(Probe));
    let (ran, machine) = run(
        Plugins::in_edition(registry, true),
        ("stub", "token", json!({}), None),
        script,
        turns,
    )
    .await;
    // Each call looked first, then ran what the plugin made of what the machine printed.
    assert_eq!(
        machine.commands(),
        ["echo probe", "echo REAL", "echo probe", "echo REAL"]
    );
    assert!(
        ran.results.iter().all(|(error, _)| !error),
        "{:?}",
        ran.results
    );
}

#[tokio::test]
async fn what_the_plugin_says_when_it_refuses_after_the_look_is_masked_too() {
    let turns = vec![call("c1", "stub_refuse", json!({})), say("done")];
    let registry = PluginRegistry::new().with(Arc::new(Probe));
    let (ran, _) = run(
        Plugins::in_edition(registry, true),
        ("stub", "token", json!({}), None),
        FakeMachineScript::default(),
        turns,
    )
    .await;
    let (is_error, text) = &ran.results[0];
    assert!(*is_error, "{text}");
    assert!(text.contains("refused"), "{text}");
    assert!(!text.contains(MASKED), "{text}");
    assert!(!ran.asked_of_the_model.contains(MASKED));
}
