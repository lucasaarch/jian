//! Plugins in a run, against a real Postgres and a scripted model: which tools an agent has from
//! the connector accounts it reaches, that a scope change is in force from the next run, that a
//! run that may only suggest keeps the read-only ones, that a tool runs for its own account only,
//! and that the build's edition decides which plugins exist. The plugins are the fixture crate's.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_core::{MessagePart, MessageParts, ProviderKind, ThreadKind};
use jian_llm::{EventStream, LlmError, Provider, Request};
use jian_plugin_api::PluginRegistry;
use jian_server::{
    AgentRunner, JobContext, JobHandler, MemoryEventBus, Model, ModelSource, RUN_KIND,
};
use jian_store::secrets::Secret;
use jian_store::{
    AgentId, AgentModel, ConnectorAccount, ConnectorAccountState, ConnectorScope, Database,
    DatabaseSource, NewAgent, NewConnectorAccount, NewJob, NewMessage, NewThread, Run, RunOrigin,
    TenantCtx, Window,
};
use jian_testkit::{
    FakeExecutor, FakeMachineScript, FakeProvider, Side, TestDb, TwoTenants, call, say,
};
use serde_json::json;

const TOKEN: &str = "synthetic_owner_token_for_tests";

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

/// An agent everyone sees, with a thread of its own.
struct Bot {
    id: AgentId,
    thread: jian_store::ThreadId,
}

async fn bot(test: &TestDb, side: &Side) -> Bot {
    let id = test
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
                agents: vec![id.clone()],
            },
        )
        .await
        .unwrap()
        .unwrap()
        .id;
    Bot { id, thread }
}

async fn account(
    test: &TestDb,
    side: &Side,
    plugin: &str,
    kind: &str,
    name: &str,
    scope: ConnectorScope,
) -> ConnectorAccount {
    test.db
        .create_connector_account(
            &side.ctx,
            &NewConnectorAccount {
                unique_name: false,
                plugin: plugin.to_owned(),
                kind: kind.to_owned(),
                name: name.to_owned(),
                scope,
                config: json!({}),
            },
            Some(&Secret::new(TOKEN)),
        )
        .await
        .unwrap()
}

/// Runs one run of `bot` (a reply to a message, or a wake) with the fixture plugins, the model
/// answering with `turns`. Returns the provider, which kept what it was asked.
async fn run(
    test: &TestDb,
    side: &Side,
    bot: &Bot,
    origin: RunOrigin,
    turns: Vec<Vec<jian_testkit::Script>>,
) -> (Arc<FakeProvider>, Run) {
    let seq = test
        .db
        .post_message(
            &side.ctx,
            &bot.thread,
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
        .start_run(&side.ctx, &bot.thread, &bot.id, seq, origin)
        .await
        .unwrap();
    let provider = FakeProvider::new(turns);
    let registry = PluginRegistry::new().with_all(jian_plugin_echo::plugins());
    let runner = AgentRunner::new(
        Arc::new(Source(provider.clone())),
        FakeExecutor::new(FakeMachineScript::default()),
        Arc::new(MemoryEventBus::new()),
    )
    .with_plugins(registry);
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
    (provider, run)
}

/// The tools of the plugins that the first request of a run offered the model, sorted.
fn plugin_tools(provider: &FakeProvider) -> Vec<String> {
    let mut names: Vec<String> = provider.requests()[0]
        .tools
        .iter()
        .map(|tool| tool.name.clone())
        .filter(|name| name.contains("__"))
        .collect();
    names.sort();
    names
}

async fn tools_of(test: &TestDb, side: &Side, bot: &Bot, origin: RunOrigin) -> Vec<String> {
    plugin_tools(&run(test, side, bot, origin, vec![say("hi")]).await.0)
}

#[tokio::test]
async fn a_shared_account_gives_its_tools_to_every_agent_and_a_listed_one_only_to_that_agent() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (a, b) = (bot(&test, &side).await, bot(&test, &side).await);
    account(&test, &side, "echo", "token", "ops", ConnectorScope::Shared).await;
    account(
        &test,
        &side,
        "echo",
        "token",
        "secret room",
        ConnectorScope::Agents(vec![a.id.clone()]),
    )
    .await;

    let for_a = tools_of(&test, &side, &a, RunOrigin::Message).await;
    let for_b = tools_of(&test, &side, &b, RunOrigin::Message).await;
    assert_eq!(
        for_a,
        [
            "echo__ops__check_secret",
            "echo__ops__note",
            "echo__ops__say",
            "echo__secret_room__check_secret",
            "echo__secret_room__note",
            "echo__secret_room__say",
        ]
    );
    // B gets the shared account's tools and has no trace of the other's, under any name.
    assert_eq!(
        for_b,
        [
            "echo__ops__check_secret",
            "echo__ops__note",
            "echo__ops__say"
        ]
    );
    test.stop().await;
}

#[tokio::test]
async fn a_change_of_scope_is_in_force_from_the_next_run() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (a, b) = (bot(&test, &side).await, bot(&test, &side).await);
    let made = account(
        &test,
        &side,
        "echo",
        "token",
        "ops",
        ConnectorScope::Agents(vec![a.id.clone()]),
    )
    .await;
    assert!(
        !tools_of(&test, &side, &a, RunOrigin::Message)
            .await
            .is_empty()
    );
    assert!(
        tools_of(&test, &side, &b, RunOrigin::Message)
            .await
            .is_empty()
    );

    let patch = |scope| jian_store::ConnectorAccountPatch {
        name: None,
        scope: Some(scope),
        unique_name: None,
    };
    let move_to_b = patch(ConnectorScope::Agents(vec![b.id.clone()]));
    test.db
        .update_connector_account(&side.ctx, &made.id, &move_to_b)
        .await
        .unwrap()
        .unwrap();
    assert!(
        tools_of(&test, &side, &a, RunOrigin::Message)
            .await
            .is_empty()
    );
    assert!(
        !tools_of(&test, &side, &b, RunOrigin::Message)
            .await
            .is_empty()
    );

    test.db
        .update_connector_account(&side.ctx, &made.id, &patch(ConnectorScope::Shared))
        .await
        .unwrap()
        .unwrap();
    assert!(
        !tools_of(&test, &side, &a, RunOrigin::Message)
            .await
            .is_empty()
    );
    test.db
        .delete_connector_account(&side.ctx, &made.id)
        .await
        .unwrap();
    assert!(
        tools_of(&test, &side, &b, RunOrigin::Message)
            .await
            .is_empty()
    );
    test.stop().await;
}

#[tokio::test]
async fn a_run_that_may_only_suggest_gets_the_read_only_tools_of_its_accounts() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let a = bot(&test, &side).await;
    account(&test, &side, "echo", "token", "ops", ConnectorScope::Shared).await;

    // A wake of an agent in the default `suggest` mode.
    let woken = tools_of(&test, &side, &a, RunOrigin::Wake).await;
    assert_eq!(woken, ["echo__ops__check_secret", "echo__ops__say"]);
    // A person's message gets the writing one too.
    let asked = tools_of(&test, &side, &a, RunOrigin::Message).await;
    assert!(asked.contains(&"echo__ops__note".to_owned()));
    test.stop().await;
}

#[tokio::test]
async fn a_tool_runs_for_its_account_and_its_event_reaches_only_the_agents_that_reach_it() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (a, b) = (bot(&test, &side).await, bot(&test, &side).await);
    account(
        &test,
        &side,
        "echo",
        "token",
        "room",
        ConnectorScope::Agents(vec![a.id.clone()]),
    )
    .await;

    let turns = vec![
        call(
            "f1",
            "find_tools",
            json!({ "queries": ["echo__room__check_secret"] }),
        ),
        call("c1", "echo__room__check_secret", json!({})),
        call(
            "f2",
            "find_tools",
            json!({ "queries": ["echo__room__note"] }),
        ),
        call("c2", "echo__room__note", json!({ "text": "build is red" })),
        say("done"),
    ];
    let (_, ran) = run(&test, &side, &a, RunOrigin::Message, turns).await;

    // The tool read the secret from the vault, and said how long it is, not what it is.
    let page = test
        .db
        .list_messages(&side.ctx, &a.thread, Window::Latest, 100)
        .await
        .unwrap()
        .unwrap();
    let results: Vec<String> = page
        .items
        .iter()
        .flat_map(|m| m.parts.iter())
        .filter_map(|part| match part {
            MessagePart::ToolResult { text, is_error, .. } => {
                assert!(!is_error, "{text}");
                (!text.starts_with("Loaded:")).then(|| text.clone())
            }
            _ => None,
        })
        .collect();
    assert_eq!(
        results,
        [
            format!("a secret of {} characters", TOKEN.len()),
            "noted on room".to_owned()
        ],
        "{ran:?}"
    );
    // The event is in A's box, named by its plugin, and not in B's.
    let later = i64::MAX / 2;
    let in_a = test
        .db
        .pending_events(&side.ctx, &a.id, later, 10)
        .await
        .unwrap();
    let in_b = test
        .db
        .pending_events(&side.ctx, &b.id, later, 10)
        .await
        .unwrap();
    assert_eq!(in_a.len(), 1);
    assert_eq!(in_a[0].kind, "plugin.echo.noted");
    assert_eq!(in_a[0].payload, json!({ "text": "build is red" }));
    assert!(in_b.is_empty());
    // The secret is in no message and no event.
    let everything = format!("{page:?}{in_a:?}");
    assert!(!everything.contains(TOKEN));
    test.stop().await;
}

#[tokio::test]
async fn another_tenants_accounts_give_nothing() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (a, b) = (&tenants.a, &tenants.b);
    account(&test, a, "echo", "token", "theirs", ConnectorScope::Shared).await;
    let mine = bot(&test, b).await;
    assert!(
        tools_of(&test, b, &mine, RunOrigin::Message)
            .await
            .is_empty()
    );
    test.stop().await;
}

#[tokio::test]
async fn a_suspended_account_gives_no_tools_until_its_service_lifts_it() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let me = bot(&test, &side).await;
    let ops = account(&test, &side, "echo", "token", "ops", ConnectorScope::Shared).await;
    account(&test, &side, "echo", "token", "dev", ConnectorScope::Shared).await;
    let state = |state| {
        let (db, ctx, id) = (&test.db, &side.ctx, &ops.id);
        async move {
            assert!(
                db.set_connector_account_state(ctx, id, state)
                    .await
                    .unwrap()
            );
        }
    };

    state(ConnectorAccountState::Suspended).await;
    let tools = tools_of(&test, &side, &me, RunOrigin::Message).await;
    assert!(
        tools.iter().all(|name| !name.starts_with("echo__ops__")),
        "{tools:?}"
    );
    assert!(
        tools.iter().any(|name| name.starts_with("echo__dev__")),
        "{tools:?}"
    );

    state(ConnectorAccountState::Active).await;
    let tools = tools_of(&test, &side, &me, RunOrigin::Message).await;
    assert!(
        tools.iter().any(|name| name.starts_with("echo__ops__")),
        "{tools:?}"
    );
    test.stop().await;
}

/// What the model read of every call in the thread of `bot`, and everything else of it as text.
async fn answers(test: &TestDb, side: &Side, bot: &Bot) -> (Vec<(String, bool)>, String) {
    let page = test
        .db
        .list_messages(&side.ctx, &bot.thread, Window::Latest, 100)
        .await
        .unwrap()
        .unwrap();
    let parts = page.items.iter().flat_map(|message| message.parts.iter());
    let answers = parts
        .filter_map(|part| match part {
            MessagePart::ToolResult { text, is_error, .. } => Some((text.clone(), *is_error)),
            _ => None,
        })
        .collect();
    (answers, format!("{page:?}"))
}

/// A run whose only call is a plan of one call of `tool`.
async fn planned(test: &TestDb, side: &Side, bot: &Bot, origin: RunOrigin, tool: &str) -> String {
    let steps = json!([{ "call": tool, "input": { "text": "from a plan" } }]);
    let turns = vec![
        call("p1", "use_tools", json!({ "steps": steps })),
        say("ok"),
    ];
    let (provider, _) = run(test, side, bot, origin, turns).await;
    let (answers, all) = answers(test, side, bot).await;
    let asked = format!("{:?}", provider.requests());
    assert!(!all.contains(TOKEN) && !asked.contains(TOKEN));
    answers.last().unwrap().0.clone()
}

async fn events(test: &TestDb, side: &Side, bot: &Bot) -> usize {
    let later = i64::MAX / 2;
    let pending = test.db.pending_events(&side.ctx, &bot.id, later, 10).await;
    let pending = pending.unwrap();
    pending
        .iter()
        .filter(|event| event.kind == "plugin.echo.noted")
        .count()
}

#[tokio::test]
async fn a_plan_calls_the_tools_of_its_own_accounts_and_never_shows_a_secret() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let a = bot(&test, &side).await;
    account(&test, &side, "echo", "token", "ops", ConnectorScope::Shared).await;
    let said = planned(
        &test,
        &side,
        &a,
        RunOrigin::Message,
        "echo__ops__check_secret",
    )
    .await;
    let length = format!("a secret of {} characters", TOKEN.len());
    assert!(said.contains(&length), "{said}");
    planned(&test, &side, &a, RunOrigin::Message, "echo__ops__note").await;
    assert_eq!(events(&test, &side, &a).await, 1);
    test.stop().await;
}

#[tokio::test]
async fn a_run_that_may_only_suggest_changes_nothing_through_a_plan() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let a = bot(&test, &side).await;
    account(&test, &side, "echo", "token", "ops", ConnectorScope::Shared).await;
    let said = planned(&test, &side, &a, RunOrigin::Wake, "echo__ops__note").await;
    assert!(
        said.contains("there is no tool `echo__ops__note`"),
        "{said}"
    );
    assert!(
        !said.contains("note("),
        "nor is it told how it is called: {said}"
    );
    assert_eq!(events(&test, &side, &a).await, 0);
    let read = planned(&test, &side, &a, RunOrigin::Wake, "echo__ops__say").await;
    assert!(read.contains("from a plan"), "{read}");
    test.stop().await;
}

#[tokio::test]
async fn a_plan_reaches_no_account_out_of_its_agents_scope() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (a, b) = (bot(&test, &side).await, bot(&test, &side).await);
    for (name, only) in [("room a", &a), ("room b", &b)] {
        let scope = ConnectorScope::Agents(vec![only.id.clone()]);
        account(&test, &side, "echo", "token", name, scope).await;
    }
    for (who, own, theirs) in [(&a, "room_a", "room_b"), (&b, "room_b", "room_a")] {
        let tool = format!("echo__{theirs}__note");
        let said = planned(&test, &side, who, RunOrigin::Message, &tool).await;
        assert!(
            said.contains(&format!("there is no tool `{tool}`")),
            "{said}"
        );
        assert!(!said.contains(&format!("echo__{theirs}__say")), "{said}");
        let own = format!("echo__{own}__say");
        let said = planned(&test, &side, who, RunOrigin::Message, &own).await;
        assert!(said.contains("from a plan"), "{said}");
    }
    assert_eq!(
        events(&test, &side, &a).await + events(&test, &side, &b).await,
        0
    );
    test.stop().await;
}

#[tokio::test]
async fn a_plan_reaches_nothing_of_another_tenant() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (a, b) = (bot(&test, &tenants.a).await, bot(&test, &tenants.b).await);
    account(
        &test,
        &tenants.a,
        "echo",
        "token",
        "alpha",
        ConnectorScope::Shared,
    )
    .await;
    account(
        &test,
        &tenants.b,
        "echo",
        "token",
        "beta",
        ConnectorScope::Shared,
    )
    .await;
    let sides = [(&tenants.a, &a, "beta"), (&tenants.b, &b, "alpha")];
    for (side, who, theirs) in sides {
        let tool = format!("echo__{theirs}__note");
        let said = planned(&test, side, who, RunOrigin::Message, &tool).await;
        assert!(
            said.contains(&format!("there is no tool `{tool}`")),
            "{said}"
        );
        assert!(!said.contains(&format!("echo__{theirs}__say")), "{said}");
    }
    assert_eq!(events(&test, &tenants.a, &a).await, 0);
    assert_eq!(events(&test, &tenants.b, &b).await, 0);
    test.stop().await;
}

/// The plugin that needs `local-process` gives its tools in the self-hosted build
/// with it and is not compiled in one without (the Cloud). Run both ways: `cargo nextest run -p
/// jian-server --no-default-features --features cloud -E 'binary(plugin_tools)'`.
#[tokio::test]
async fn a_build_without_local_process_has_no_local_process_plugin() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let a = bot(&test, &side).await;
    account(
        &test,
        &side,
        "echolocal",
        "process",
        "box",
        ConnectorScope::Shared,
    )
    .await;
    let tools = tools_of(&test, &side, &a, RunOrigin::Message).await;
    if cfg!(feature = "self-hosted") {
        assert_eq!(tools, ["echolocal__box__say"]);
    } else {
        // The account is stored, but no plugin of this build runs it.
        assert!(tools.is_empty(), "{tools:?}");
    }
    test.stop().await;
}

#[tokio::test]
async fn an_accounts_tools_wait_to_be_looked_for_under_its_name_and_a_persons_go_together() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let bot = bot(&test, &side).await;
    account(
        &test,
        &side,
        "echo",
        "token",
        "Ops room",
        ConnectorScope::Shared,
    )
    .await;
    let registry = PluginRegistry::new().with_all(jian_plugin_echo::plugins());
    let tools = jian_server::Plugins::new(registry)
        .tools(&test.db, &side.ctx, &bot.id, &[])
        .await;
    assert_eq!(tools.len(), 3);
    for tool in &tools {
        let label = "echo ops_room".to_owned();
        assert_eq!(
            tool.family(),
            jian_runtime::Family::Account(label),
            "{}",
            tool.name()
        );
    }
    for tool in jian_server::people_tools(None) {
        assert_eq!(tool.family(), jian_runtime::PEOPLE, "{}", tool.name());
    }
    // A stranger's run has one tool, and nothing to look for.
    let stranger = jian_server::stranger_tools(None);
    let only = stranger.get(jian_server::TELL_CREATOR).unwrap();
    assert_eq!(only.family(), jian_runtime::Family::Core);
    test.stop().await;
}
