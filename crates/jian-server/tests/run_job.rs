//! The `agent.run` job against a real Postgres, a scripted model and a scripted machine: it runs
//! as its own tenant, a panic ends only that run, a stop cuts the stream or the tool, an open
//! breaker costs the provider nothing, and only people who see the thread hear the run.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use jian_core::{MessageParts, ProviderKind, ThreadKind, Visibility};
use jian_exec::Executor;
use jian_llm::{BreakerConfig, CircuitBreakers, Event, EventStream, LlmError, Provider, Request};
use jian_protocol::client::{Delta, DeltaPayload, Topic};
use jian_protocol::runs::RunStateView;
use jian_runtime::RunConfig;
use jian_server::{
    AgentRunner, Ended, EventBus, JobContext, JobHandler, Left, MemoryEventBus, Model, ModelSource,
    RUN_KIND, Working,
};
use jian_store::{
    AgentModel, Database, DatabaseSource, NewAgent, NewJob, NewMessage, NewThread, Run, RunOrigin,
    RunState, TenantCtx, ThreadId, Viewer,
};
use jian_testkit::{
    FakeExecutor, FakeMachineScript, FakeProvider, Gate, Script, Side, TestDb, TwoTenants, call,
    say,
};
use serde_json::json;

/// Lets a test keep its handle on a provider the runner owns.
struct Shared(Arc<FakeProvider>);

impl Provider for Shared {
    fn stream<'a>(&'a self, request: &'a Request) -> BoxFuture<'a, Result<EventStream, LlmError>> {
        self.0.stream(request)
    }

    fn list_models(&self) -> BoxFuture<'_, Result<Vec<jian_core::ModelInfo>, LlmError>> {
        self.0.list_models()
    }
}

type Chosen = Arc<Mutex<Vec<Option<AgentModel>>>>;

/// Each tenant answers with a model of its own. It keeps what each run's agent chose.
#[derive(Default)]
struct Source(HashMap<String, Arc<dyn Provider>>, Chosen);

impl ModelSource for Source {
    fn model_for(
        &self,
        tenant: &TenantCtx,
        chosen: Option<AgentModel>,
    ) -> BoxFuture<'_, Option<Model>> {
        self.1.lock().unwrap().push(chosen);
        self.model(tenant)
    }

    fn model(&self, tenant: &TenantCtx) -> BoxFuture<'_, Option<Model>> {
        let provider = self.0.get(&tenant.id().to_string()).cloned();
        Box::pin(async move {
            Some(Model {
                provider: provider?,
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

struct World {
    thread: ThreadId,
    run: Run,
}

async fn world(test: &TestDb, side: &Side) -> World {
    let who = Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    };
    let agent = test
        .db
        .create_agent(
            &side.ctx,
            &who,
            &NewAgent {
                name: "pear".to_owned(),
                description: String::new(),
                role: None,
                instructions: "Be brief.".to_owned(),
                avatar: None,
                visibility: Visibility::Workspace,
                viewers: Vec::new(),
            },
        )
        .await
        .unwrap()
        .id;
    let thread = test
        .db
        .create_thread(
            &side.ctx,
            &who,
            &NewThread {
                kind: ThreadKind::Dm,
                title: None,
                members: Vec::new(),
                agents: vec![agent.clone()],
            },
        )
        .await
        .unwrap()
        .unwrap()
        .id;
    let seq = test
        .db
        .post_message(
            &side.ctx,
            &who,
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
        .start_run(
            &side.ctx,
            &thread,
            &agent,
            Some(&side.admin.account_id),
            seq,
            RunOrigin::Message,
        )
        .await
        .unwrap();
    World { thread, run }
}

/// The job as the queue holds it, with the tenant and database it runs as.
async fn context(test: &TestDb, side: &Side, run: &Run) -> JobContext {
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
    JobContext {
        job,
        tenant: side.ctx.clone(),
        db: Arc::new(db),
    }
}

async fn state(test: &TestDb, side: &Side, run: &Run) -> Run {
    test.db
        .run_by_id(&side.ctx, &run.id)
        .await
        .unwrap()
        .unwrap()
}

fn runner(
    models: Source,
    executor: Arc<dyn Executor>,
    events: Arc<dyn EventBus>,
) -> Arc<AgentRunner> {
    Arc::new(AgentRunner::new(Arc::new(models), executor, events))
}

fn drain(subscription: &mut jian_server::Subscription) -> Vec<Delta> {
    let mut deltas = subscription.replay.clone();
    while let Ok(delta) = subscription.live.try_recv() {
        deltas.push(delta);
    }
    deltas
}

#[tokio::test]
async fn a_panicking_tool_fails_its_run_while_another_tenants_run_finishes() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (a, b) = (&tenants.a, &tenants.b);
    let (wa, wb) = (world(&test, a).await, world(&test, b).await);

    let mut models = Source::default();
    let reads: Arc<dyn Provider> = Arc::new(Shared(FakeProvider::new(vec![call(
        "c1",
        "read_file",
        json!({ "path": "/x" }),
    )])));
    let chats: Arc<dyn Provider> = Arc::new(Shared(FakeProvider::new(vec![say("hi")])));
    models.0.insert(a.id.to_string(), reads);
    models.0.insert(b.id.to_string(), chats);
    let machine = FakeExecutor::new(FakeMachineScript {
        panics: true,
        ..FakeMachineScript::default()
    });
    let bus = Arc::new(MemoryEventBus::new());
    let handler = runner(models, machine.clone(), bus.clone());

    // Who hears tenant A's run: the member in the thread; not the peer who cannot see it, and
    // not the other tenant's admin.
    let mut member = bus
        .subscribe_scoped(
            &a.id,
            Topic::Threads,
            Some(a.admin.account_id.as_str()),
            None,
        )
        .await;
    let mut peer = bus
        .subscribe_scoped(
            &a.id,
            Topic::Threads,
            Some(a.peer.account_id.as_str()),
            None,
        )
        .await;
    let mut other = bus
        .subscribe_scoped(
            &b.id,
            Topic::Threads,
            Some(a.admin.account_id.as_str()),
            None,
        )
        .await;

    let (ra, rb) = tokio::join!(
        handler.handle(context(&test, a, &wa.run).await),
        handler.handle(context(&test, b, &wb.run).await),
    );
    ra.unwrap();
    rb.unwrap();

    let failed = state(&test, a, &wa.run).await;
    assert_eq!(failed.state, RunState::Failed, "{failed:?}");
    assert_eq!(failed.error.as_deref(), Some("the run crashed"));
    assert_eq!(machine.opened(), 1);
    assert!(failed.used_machine && failed.machine_ms > 0);
    assert_eq!(state(&test, b, &wb.run).await.state, RunState::Done);

    let heard = drain(&mut member);
    assert!(heard.iter().any(|d| matches!(
        &d.payload,
        DeltaPayload::RunUpdated(view) if view.state == RunStateView::Failed
    )));
    assert!(
        drain(&mut peer).is_empty(),
        "someone who cannot see the thread heard it"
    );
    // Tenant B's run said "hi" on B's feed only.
    let theirs = drain(&mut other);
    assert!(theirs.iter().all(|d| match &d.payload {
        DeltaPayload::RunDelta(delta) => delta.thread_id == wb.thread.to_string(),
        _ => true,
    }));
    test.stop().await;
}

#[tokio::test]
async fn a_member_hears_the_run_write_and_the_message_that_holds_it() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let w = world(&test, &a).await;
    let mut models = Source::default();
    let chat: Arc<dyn Provider> = Arc::new(Shared(FakeProvider::new(vec![say("hi there")])));
    models.0.insert(a.id.to_string(), chat);
    let bus = Arc::new(MemoryEventBus::new());
    let handler = runner(
        models,
        FakeExecutor::new(FakeMachineScript::default()),
        bus.clone(),
    );
    let mut member = bus
        .subscribe_scoped(
            &a.id,
            Topic::Threads,
            Some(a.admin.account_id.as_str()),
            None,
        )
        .await;

    handler
        .handle(context(&test, &a, &w.run).await)
        .await
        .unwrap();
    let heard = drain(&mut member);
    assert!(
        heard.iter().any(
            |d| matches!(&d.payload, DeltaPayload::RunDelta(delta) if delta.text == "hi there")
        )
    );
    assert!(
        heard
            .iter()
            .any(|d| matches!(&d.payload, DeltaPayload::MessageCreated(_)))
    );
    assert_eq!(state(&test, &a, &w.run).await.state, RunState::Done);
    test.stop().await;
}

#[tokio::test]
async fn a_member_hears_an_artifact_being_written_and_then_made() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let w = world(&test, &a).await;
    let mut models = Source::default();
    let turns = vec![
        call(
            "a1",
            "create_artifact",
            json!({ "kind": "html", "title": "Page", "content": "<p>hi</p>" }),
        ),
        say("made it"),
    ];
    let chat: Arc<dyn Provider> = Arc::new(Shared(FakeProvider::new(turns)));
    models.0.insert(a.id.to_string(), chat);
    let bus = Arc::new(MemoryEventBus::new());
    let handler = runner(
        models,
        FakeExecutor::new(FakeMachineScript::default()),
        bus.clone(),
    );
    let account = Some(a.admin.account_id.as_str());
    let mut threads = bus
        .subscribe_scoped(&a.id, Topic::Threads, account, None)
        .await;
    let mut artifacts = bus
        .subscribe_scoped(&a.id, Topic::Artifacts, account, None)
        .await;

    handler
        .handle(context(&test, &a, &w.run).await)
        .await
        .unwrap();
    assert_eq!(state(&test, &a, &w.run).await.state, RunState::Done);
    // The writing goes to the thread's audience, before what was saved.
    let writing: Vec<_> = drain(&mut threads)
        .into_iter()
        .filter_map(|d| match d.payload {
            DeltaPayload::ArtifactWriting(writing) => Some(writing),
            _ => None,
        })
        .collect();
    assert_eq!(writing.len(), 1);
    assert_eq!(writing[0].thread_id, w.thread.to_string());
    assert_eq!(
        (
            writing[0].kind.as_str(),
            writing[0].title.as_str(),
            writing[0].chars
        ),
        ("html", "Page", 9)
    );
    let made: Vec<_> = drain(&mut artifacts)
        .into_iter()
        .filter_map(|d| match d.payload {
            DeltaPayload::ArtifactCreated(view) => Some(view),
            _ => None,
        })
        .collect();
    assert_eq!(made.len(), 1);
    assert_eq!(
        made[0].thread_id.as_deref(),
        Some(w.thread.to_string().as_str())
    );
    test.stop().await;
}

/// The instance that runs these does not listen, so this is also a stop whose notice was lost.
#[tokio::test]
async fn a_stop_cuts_the_stream_and_the_running_tool() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;

    // Mid-stream: the model is in the middle of a turn when the stop comes.
    let w = world(&test, &a).await;
    let stream_gate = Gate::new();
    let mut models = Source::default();
    let slow: Arc<dyn Provider> = Arc::new(Shared(FakeProvider::new(vec![vec![
        Script::Event(Event::Text("par".to_owned())),
        Script::Gate(stream_gate.clone()),
    ]])));
    models.0.insert(a.id.to_string(), slow);
    let bus: Arc<dyn EventBus> = Arc::new(MemoryEventBus::new());
    let handler = runner(
        models,
        FakeExecutor::new(FakeMachineScript::default()),
        bus.clone(),
    );
    let job = tokio::spawn({
        let (handler, ctx) = (handler.clone(), context(&test, &a, &w.run).await);
        async move { handler.handle(ctx).await }
    });
    stream_gate.reached.notified().await;
    test.db
        .request_run_stop(&a.ctx, &w.thread, &w.run.id)
        .await
        .unwrap()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(10), job)
        .await
        .expect("the stop did not cut the stream")
        .unwrap()
        .unwrap();
    assert_eq!(state(&test, &a, &w.run).await.state, RunState::Stopped);

    // Mid-tool: the machine is awake and the command has not come back.
    let w = world(&test, &a).await;
    let tool_gate = Gate::new();
    let mut models = Source::default();
    let reads: Arc<dyn Provider> = Arc::new(Shared(FakeProvider::new(vec![call(
        "c1",
        "read_file",
        json!({ "path": "/x" }),
    )])));
    models.0.insert(a.id.to_string(), reads);
    let machine = FakeExecutor::new(FakeMachineScript {
        gate: Some(tool_gate.clone()),
        ..FakeMachineScript::default()
    });
    let handler = runner(models, machine.clone(), bus);
    let job = tokio::spawn({
        let (handler, ctx) = (handler.clone(), context(&test, &a, &w.run).await);
        async move { handler.handle(ctx).await }
    });
    tool_gate.reached.notified().await;
    test.db
        .request_run_stop(&a.ctx, &w.thread, &w.run.id)
        .await
        .unwrap()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(10), job)
        .await
        .expect("the stop did not cut the tool")
        .unwrap()
        .unwrap();
    let stopped = state(&test, &a, &w.run).await;
    assert_eq!(stopped.state, RunState::Stopped);
    assert!(
        stopped.used_machine && stopped.machine_ms > 0,
        "{stopped:?}"
    );
    test.stop().await;
}

/// A run in hand of an instance, in the middle of its model's answer: the instance's own pool
/// (no other one's calls reach it but through the database), and its job.
async fn in_hand(
    test: &TestDb,
    side: &Side,
) -> (
    World,
    Arc<Database>,
    tokio::task::JoinHandle<Result<(), jian_server::JobError>>,
) {
    let w = world(test, side).await;
    let gate = Gate::new();
    let mut models = Source::default();
    let slow: Arc<dyn Provider> = Arc::new(Shared(FakeProvider::new(vec![vec![
        Script::Event(Event::Text("par".to_owned())),
        Script::Gate(gate.clone()),
    ]])));
    models.0.insert(side.id.to_string(), slow);
    let handler = runner(
        models,
        FakeExecutor::new(FakeMachineScript::default()),
        Arc::new(MemoryEventBus::new()),
    );
    let context = context(test, side, &w.run).await;
    let db = context.db.clone();
    let job = tokio::spawn(async move { handler.handle(context).await });
    gate.reached.notified().await;
    (w, db, job)
}

/// What an instance's job runner does besides: it listens.
fn listen(db: Arc<Database>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut wakeups = db.job_wakeups().await.unwrap();
        while wakeups.next().await.is_ok() {}
    })
}

#[tokio::test]
async fn a_stop_asked_of_another_instance_is_heard_at_once() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let (w, db, job) = in_hand(&test, &a).await;
    let ear = listen(db);
    // Its listening and the run's first look at its row are behind it: what ends it is the notice.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let asked = Instant::now();
    test.db
        .request_run_stop(&a.ctx, &w.thread, &w.run.id)
        .await
        .unwrap()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(10), job)
        .await
        .expect("the stop was not heard")
        .unwrap()
        .unwrap();
    let took = asked.elapsed();
    assert_eq!(state(&test, &a, &w.run).await.state, RunState::Stopped);
    assert!(took < Duration::from_millis(1000), "it took {took:?}");
    ear.abort();
    test.stop().await;
}

#[tokio::test]
async fn a_notice_stops_no_run_that_its_own_tenant_did_not_ask_to_stop() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    for (actor, victim) in tenants.crossings() {
        let (w, db, job) = in_hand(&test, victim).await;
        let ear = listen(db);
        tokio::time::sleep(Duration::from_millis(300)).await;
        // Through the store, in the victim's thread and by the victim's run.
        let asked = test
            .db
            .request_run_stop(&actor.ctx, &w.thread, &w.run.id)
            .await
            .unwrap();
        assert!(asked.is_none());
        // And past it: the notice itself, made up.
        jian_testkit::notify(&test.url, "jian_run_stop", &w.run.id).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(!job.is_finished(), "another tenant stopped the run");
        assert_eq!(state(&test, victim, &w.run).await.state, RunState::Running);
        job.abort();
        ear.abort();
    }
    test.stop().await;
}

#[tokio::test]
async fn a_run_over_the_limit_of_runs_waits_its_turn_however_long_that_is() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let one = jian_store::Quotas {
        max_concurrent_runs: Some(1),
        ..jian_store::Quotas::default()
    };
    test.db.set_quotas(&a.ctx, &one).await.unwrap();
    let (first, _, job) = in_hand(&test, &a).await;

    let second = world(&test, &a).await;
    let mut models = Source::default();
    models.0.insert(
        a.id.to_string(),
        Arc::new(Shared(FakeProvider::new(vec![say("here")]))),
    );
    let handler = runner(
        models,
        FakeExecutor::new(FakeMachineScript::default()),
        Arc::new(MemoryEventBus::new()),
    );
    // More often than a job has attempts: it is told to come back, and the run is left to wait.
    for _ in 0..7 {
        let refused = handler.handle(context(&test, &a, &second.run).await).await;
        assert!(
            matches!(refused, Err(jian_server::JobError::Later(_))),
            "{refused:?}"
        );
        assert_eq!(state(&test, &a, &second.run).await.state, RunState::Queued);
    }
    test.db
        .request_run_stop(&a.ctx, &first.thread, &first.run.id)
        .await
        .unwrap()
        .unwrap();
    job.await.unwrap().unwrap();
    handler
        .handle(context(&test, &a, &second.run).await)
        .await
        .unwrap();
    assert_eq!(state(&test, &a, &second.run).await.state, RunState::Done);
    test.stop().await;
}

#[tokio::test]
async fn an_open_breaker_fails_the_run_without_calling_the_provider() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let breakers = CircuitBreakers::new(BreakerConfig {
        failures: 1,
        open_for: Duration::from_secs(60),
    });
    let fake = FakeProvider::new(vec![vec![Script::Fail(LlmError::Overloaded)]]);
    let guarded: Arc<dyn Provider> =
        Arc::from(breakers.guard("fake:", Box::new(Shared(fake.clone()))));
    let mut models = Source::default();
    models.0.insert(a.id.to_string(), guarded);
    // Runs that wait for nothing: an outage longer than a run waits ends it.
    let config = RunConfig {
        retry_for: Duration::ZERO,
        ..RunConfig::default()
    };
    let machine = FakeExecutor::new(FakeMachineScript::default());
    let bus = Arc::new(MemoryEventBus::new());
    let handler = Arc::new(AgentRunner::new(Arc::new(models), machine, bus).with_config(config));

    // The first run meets the failure that opens the breaker; the second is refused outright.
    let first = world(&test, &a).await;
    handler
        .handle(context(&test, &a, &first.run).await)
        .await
        .unwrap();
    assert_eq!(state(&test, &a, &first.run).await.state, RunState::Failed);
    let calls = fake.streams();
    let second = world(&test, &a).await;
    handler
        .handle(context(&test, &a, &second.run).await)
        .await
        .unwrap();
    let refused = state(&test, &a, &second.run).await;
    assert_eq!(refused.state, RunState::Failed, "{refused:?}");
    assert_eq!(
        fake.streams(),
        calls,
        "the provider was called with the breaker open"
    );
    test.stop().await;
}

/// A run waits out an outage for minutes, and a stop does not wait with it.
#[tokio::test]
async fn a_run_that_waits_for_its_model_is_stopped_at_once() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let w = world(&test, &a).await;
    let fake = FakeProvider::new(vec![vec![Script::Fail(LlmError::Overloaded)]]);
    let mut models = Source::default();
    models
        .0
        .insert(a.id.to_string(), Arc::new(Shared(fake.clone())));
    let config = RunConfig {
        retry_wait: Duration::from_mins(5),
        ..RunConfig::default()
    };
    let machine = FakeExecutor::new(FakeMachineScript::default());
    let bus = Arc::new(MemoryEventBus::new());
    let handler = Arc::new(AgentRunner::new(Arc::new(models), machine, bus).with_config(config));
    let ctx = context(&test, &a, &w.run).await;
    let job = tokio::spawn(async move { handler.handle(ctx).await });
    while fake.streams() == 0 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    test.db
        .request_run_stop(&a.ctx, &w.thread, &w.run.id)
        .await
        .unwrap()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(10), job)
        .await
        .expect("the stop did not cut the wait")
        .unwrap()
        .unwrap();
    assert_eq!(state(&test, &a, &w.run).await.state, RunState::Stopped);
    assert_eq!(fake.streams(), 1);
    test.stop().await;
}

fn shell_runner(
    test_side: &Side,
    shell: Vec<Vec<Script>>,
    config: RunConfig,
) -> (Arc<AgentRunner>, Arc<FakeExecutor>, Chosen) {
    let mut models = Source::default();
    let provider: Arc<dyn Provider> = Arc::new(Shared(FakeProvider::new(shell)));
    models.0.insert(test_side.id.to_string(), provider);
    let chosen = models.1.clone();
    let machine = FakeExecutor::new(FakeMachineScript {
        output: "listed".into(),
        ..FakeMachineScript::default()
    });
    let handler = Arc::new(
        AgentRunner::new(
            Arc::new(models),
            machine.clone(),
            Arc::new(MemoryEventBus::new()),
        )
        .with_config(config),
    );
    (handler, machine, chosen)
}

#[tokio::test]
async fn a_shell_call_runs_in_the_same_job_and_the_run_never_waits_for_a_person() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let w = world(&test, &a).await;
    let turns = vec![
        call("c1", "shell", json!({ "command": "ls" })),
        say("listed"),
    ];
    let (handler, machine, _) = shell_runner(&a, turns, RunConfig::default());

    tokio::time::timeout(
        Duration::from_secs(10),
        handler.handle(context(&test, &a, &w.run).await),
    )
    .await
    .expect("the job did not finish")
    .unwrap();
    // One job, start to end: no parked run, no second job to answer.
    assert_eq!(state(&test, &a, &w.run).await.state, RunState::Done);
    assert_eq!(machine.commands(), ["ls"]);
    test.stop().await;
}

#[tokio::test]
async fn an_agents_chosen_model_reaches_its_run_and_without_one_the_default_is_used() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;

    let plain = world(&test, &a).await;
    let (handler, _, chosen) = shell_runner(&a, vec![say("hi")], RunConfig::default());
    handler
        .handle(context(&test, &a, &plain.run).await)
        .await
        .unwrap();
    assert_eq!(*chosen.lock().unwrap(), [None]);

    let picked = world(&test, &a).await;
    let model = AgentModel {
        account: "acct_one".to_owned(),
        model: "big-1".to_owned(),
        effort: None,
        fast: false,
    };
    test.db
        .set_agent_model(&a.ctx, &picked.run.agent, Some(&model))
        .await
        .unwrap();
    let (handler, _, chosen) = shell_runner(&a, vec![say("hi")], RunConfig::default());
    handler
        .handle(context(&test, &a, &picked.run).await)
        .await
        .unwrap();
    assert_eq!(*chosen.lock().unwrap(), [Some(model)]);
    assert_eq!(state(&test, &a, &picked.run).await.state, RunState::Done);

    // Taking the choice back goes to the default again.
    test.db
        .set_agent_model(&a.ctx, &picked.run.agent, None)
        .await
        .unwrap();
    assert_eq!(
        test.db
            .agent_model(&a.ctx, &picked.run.agent)
            .await
            .unwrap(),
        None
    );
    test.stop().await;
}

// ---- Objectives and auto-continue ----

struct Objective {
    handler: Arc<AgentRunner>,
    model: Arc<FakeProvider>,
    bus: Arc<MemoryEventBus>,
    world: World,
}

/// A thread whose agent has an open objective, answered by `turns`.
async fn objective_world(test: &TestDb, side: &Side, turns: Vec<Vec<Script>>) -> Objective {
    let world = world(test, side).await;
    test.db
        .set_objective(
            &side.ctx,
            &world.thread,
            &world.run.agent,
            "ship the report",
            Some(&side.admin.account_id),
        )
        .await
        .unwrap();
    let model = FakeProvider::new(turns);
    let mut models = Source::default();
    models
        .0
        .insert(side.id.to_string(), Arc::new(Shared(model.clone())));
    let bus = Arc::new(MemoryEventBus::new());
    let handler = runner(
        models,
        FakeExecutor::new(FakeMachineScript::default()),
        bus.clone(),
    );
    Objective {
        handler,
        model,
        bus,
        world,
    }
}

impl Objective {
    async fn objective(&self, test: &TestDb, side: &Side) -> jian_store::Objective {
        test.db
            .objective(&side.ctx, &self.world.thread, &self.world.run.agent)
            .await
            .unwrap()
            .unwrap()
    }

    async fn runs(&self, test: &TestDb, side: &Side) -> Vec<Run> {
        let mut runs = test
            .db
            .list_runs(&side.ctx, &self.world.thread, 50)
            .await
            .unwrap();
        runs.reverse();
        runs
    }

    /// Runs the thread's runs one after another as the queue would, until none is queued.
    async fn drain(&self, test: &TestDb, side: &Side) {
        loop {
            let next = self
                .runs(test, side)
                .await
                .into_iter()
                .find(|run| run.state == RunState::Queued);
            let Some(next) = next else { return };
            self.handler
                .handle(context(test, side, &next).await)
                .await
                .unwrap();
        }
    }
}

#[tokio::test]
async fn an_open_objective_continues_the_run_until_the_agent_completes_it() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let o = objective_world(
        &test,
        &a,
        vec![
            say("on it"),
            call("c1", "complete_objective", json!({ "note": "sent" })),
            say("done"),
        ],
    )
    .await;

    o.drain(&test, &a).await;
    let runs = o.runs(&test, &a).await;
    let origins: Vec<_> = runs.iter().map(|run| run.origin).collect();
    assert_eq!(origins, [RunOrigin::Message, RunOrigin::Continue]);
    assert!(runs.iter().all(|run| run.state == RunState::Done));
    let objective = o.objective(&test, &a).await;
    assert_eq!(objective.state, jian_store::ObjectiveState::Done);
    assert_eq!(objective.note.as_deref(), Some("sent"));
    // Three model calls: the first run, then the continuation's tool call and its answer. Nothing
    // continued the completed objective.
    assert_eq!(o.model.streams(), 3);

    // The continuation was told the objective, and why it was called again.
    let requests = o.model.requests();
    // With the turn, not in the part that is cached: an objective comes and goes.
    let told: Vec<String> = requests[1]
        .messages
        .iter()
        .flat_map(|message| &message.parts)
        .filter_map(|part| match part {
            jian_llm::Part::Text(block) => Some(block.text.clone()),
            _ => None,
        })
        .collect();
    assert!(
        told.iter()
            .any(|text| text.contains("Your objective in this conversation: ship the report")),
        "{told:?}"
    );
    let last = requests[1].messages.last().unwrap();
    assert!(format!("{last:?}").contains("Keep working on your objective: ship the report"));
    test.stop().await;
}

/// Going on by itself would be to answer its own question.
#[tokio::test]
async fn an_open_objective_waits_for_the_answer_to_what_the_agent_asked() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let question = json!({
        "question": "Ship it today?",
        "options": [{ "label": "Yes" }, { "label": "No" }]
    });
    let turns = vec![call("c1", "ask", json!({ "questions": [question] }))];
    let o = objective_world(&test, &a, turns).await;
    o.drain(&test, &a).await;
    let runs = o.runs(&test, &a).await;
    assert_eq!(runs.len(), 1, "{runs:?}");
    assert_eq!(runs[0].state, RunState::Done);
    assert_eq!(o.model.streams(), 1);
    assert_eq!(
        o.objective(&test, &a).await.state,
        jian_store::ObjectiveState::Open
    );
    test.stop().await;
}

#[tokio::test]
async fn a_blocked_objective_does_not_continue_and_only_a_new_one_reopens_it() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let o = objective_world(
        &test,
        &a,
        vec![
            say("on it"),
            call(
                "c1",
                "block_objective",
                json!({ "note": "need the API key" }),
            ),
            say("waiting for you"),
        ],
    )
    .await;

    o.drain(&test, &a).await;
    assert_eq!(o.runs(&test, &a).await.len(), 2);
    let objective = o.objective(&test, &a).await;
    assert_eq!(objective.state, jian_store::ObjectiveState::Blocked);
    assert_eq!(objective.note.as_deref(), Some("need the API key"));

    // A person's message gives nothing back to a blocked objective; setting it anew does.
    let (run, _) = test
        .db
        .start_run(
            &a.ctx,
            &o.world.thread,
            &o.world.run.agent,
            Some(&a.admin.account_id),
            1,
            RunOrigin::Message,
        )
        .await
        .unwrap();
    assert_eq!(
        o.objective(&test, &a).await.state,
        jian_store::ObjectiveState::Blocked
    );
    test.db
        .set_run_state(&a.ctx, &run.id, RunState::Stopped, None)
        .await
        .unwrap();
    let again = test
        .db
        .set_objective(
            &a.ctx,
            &o.world.thread,
            &o.world.run.agent,
            "ship it anyway",
            Some(&a.admin.account_id),
        )
        .await
        .unwrap();
    assert_eq!(again.state, jian_store::ObjectiveState::Open);
    assert_eq!((again.note, again.idle_runs), (None, 0));
    test.stop().await;
}

#[tokio::test]
async fn runs_that_do_nothing_stop_at_the_ceiling_and_work_or_a_person_resets_the_count() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let o = objective_world(
        &test,
        &a,
        vec![
            say("on it"),
            // A continuation that does something resets the count...
            call("c1", "remember", json!({ "key": "k", "content": "v" })),
            say("noted"),
            // ...and then only talking runs into the ceiling.
            say("hm"),
            say("hm"),
            say("hm"),
            say("never asked"),
        ],
    )
    .await;
    let mut member = o
        .bus
        .subscribe_scoped(
            &a.id,
            Topic::Threads,
            Some(a.admin.account_id.as_str()),
            None,
        )
        .await;

    o.drain(&test, &a).await;
    let runs = o.runs(&test, &a).await;
    // The person's run, the one that worked, and MAX_IDLE_CONTINUATIONS that did not.
    assert_eq!(
        runs.len(),
        2 + usize::try_from(jian_server::MAX_IDLE_CONTINUATIONS).unwrap()
    );
    assert!(runs.iter().all(|run| run.state == RunState::Done));
    assert_eq!(o.model.streams(), 6);
    let objective = o.objective(&test, &a).await;
    assert_eq!(objective.state, jian_store::ObjectiveState::Blocked);
    assert_eq!(objective.idle_runs, jian_server::MAX_IDLE_CONTINUATIONS);
    assert!(objective.note.unwrap().contains("waiting for a person"));
    // The people of the thread were told it stopped.
    let heard = drain(&mut member);
    assert!(heard.iter().any(|d| matches!(
        &d.payload,
        DeltaPayload::ObjectiveUpdated(view)
            if view.state == jian_protocol::objectives::ObjectiveStateView::Blocked
    )));
    test.stop().await;
}

#[tokio::test]
async fn a_person_who_writes_during_a_continuation_opens_no_second_run_and_resets_the_count() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let o = objective_world(&test, &a, vec![say("on it")]).await;
    o.handler
        .handle(context(&test, &a, &o.world.run).await)
        .await
        .unwrap();
    let queued = o.runs(&test, &a).await.pop().unwrap();
    assert_eq!(
        (queued.origin, queued.state),
        (RunOrigin::Continue, RunState::Queued)
    );

    // The objective had been idling; the person's message gives the tries back, and joins the
    // continuation that is already there.
    test.db
        .note_objective_run(&a.ctx, &o.world.thread, &o.world.run.agent, false, 99, "x")
        .await
        .unwrap();
    assert_eq!(o.objective(&test, &a).await.idle_runs, 1);
    let (joined, created) = test
        .db
        .start_run(
            &a.ctx,
            &o.world.thread,
            &o.world.run.agent,
            Some(&a.admin.account_id),
            queued.trigger_seq,
            RunOrigin::Message,
        )
        .await
        .unwrap();
    assert!(!created);
    assert_eq!(joined.id, queued.id);
    assert_eq!(o.objective(&test, &a).await.idle_runs, 0);
    assert_eq!(o.runs(&test, &a).await.len(), 2);
    test.stop().await;
}

#[tokio::test]
async fn a_failed_or_stopped_run_does_not_continue_and_a_dropped_objective_is_not_run() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;

    let failing = objective_world(&test, &a, vec![vec![Script::Fail(LlmError::Auth)]]).await;
    failing.drain(&test, &a).await;
    let runs = failing.runs(&test, &a).await;
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].state, RunState::Failed);
    assert_eq!(
        failing.objective(&test, &a).await.state,
        jian_store::ObjectiveState::Open
    );

    let gate = Gate::new();
    let stopped = objective_world(
        &test,
        &a,
        vec![vec![
            Script::Event(Event::Text("par".to_owned())),
            Script::Gate(gate.clone()),
        ]],
    )
    .await;
    let job = tokio::spawn({
        let (handler, ctx) = (
            stopped.handler.clone(),
            context(&test, &a, &stopped.world.run).await,
        );
        async move { handler.handle(ctx).await }
    });
    gate.reached.notified().await;
    test.db
        .request_run_stop(&a.ctx, &stopped.world.thread, &stopped.world.run.id)
        .await
        .unwrap()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(10), job)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let runs = stopped.runs(&test, &a).await;
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].state, RunState::Stopped);

    // A continuation queued before the objective was dropped ends without asking the model.
    let dropped = objective_world(&test, &a, vec![say("on it")]).await;
    dropped
        .handler
        .handle(context(&test, &a, &dropped.world.run).await)
        .await
        .unwrap();
    test.db
        .end_objective(
            &a.ctx,
            &dropped.world.thread,
            &dropped.world.run.agent,
            &[jian_store::ObjectiveState::Open],
            jian_store::ObjectiveState::Cancelled,
            None,
        )
        .await
        .unwrap()
        .unwrap();
    dropped.drain(&test, &a).await;
    let runs = dropped.runs(&test, &a).await;
    assert_eq!(runs[1].state, RunState::Stopped);
    assert_eq!(dropped.model.streams(), 1);
    test.stop().await;
}

#[tokio::test]
async fn an_objective_of_one_tenant_neither_continues_nor_is_heard_in_the_other() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (a, b) = (&tenants.a, &tenants.b);
    let oa = objective_world(&test, a, vec![say("on it")]).await;
    let wb = world(&test, b).await;
    let mut hears_b = oa
        .bus
        .subscribe_scoped(
            &b.id,
            Topic::Threads,
            Some(b.admin.account_id.as_str()),
            None,
        )
        .await;

    oa.drain(&test, a).await;
    // B has no objective and its run (never driven here) was not touched by A's.
    assert!(
        test.db
            .objective(&b.ctx, &wb.thread, &wb.run.agent)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        test.db
            .list_runs(&b.ctx, &wb.thread, 10)
            .await
            .unwrap()
            .len(),
        1
    );
    assert!(drain(&mut hears_b).is_empty());
    test.stop().await;
}

/// Every continuation is paid for: one that always has something to do still ends by itself.
#[tokio::test]
async fn an_objective_that_never_ends_waits_for_a_person_in_the_end() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let w = world(&test, &a).await;
    let (db, ctx, thread, agent) = (&test.db, &a.ctx, &w.thread, &w.run.agent);
    db.set_run_state(ctx, &w.run.id, RunState::Done, None)
        .await
        .unwrap();
    let mut counts = Vec::new();
    for origin in [
        RunOrigin::Continue,
        RunOrigin::Continue,
        RunOrigin::Continue,
        // Anything else that starts a run begins the count again.
        RunOrigin::Schedule,
        RunOrigin::Continue,
    ] {
        let (run, created) = db
            .start_run(ctx, thread, agent, None, 1, origin)
            .await
            .unwrap();
        assert!(created);
        db.set_run_state(ctx, &run.id, RunState::Done, None)
            .await
            .unwrap();
        counts.push(db.continuations(ctx, thread, agent).await.unwrap());
    }
    assert_eq!(counts, [1, 2, 3, 0, 1]);
    test.stop().await;
}

/// The same models, none of which calls tools.
struct NoTools(Source);

impl ModelSource for NoTools {
    fn model(&self, tenant: &TenantCtx) -> BoxFuture<'_, Option<Model>> {
        let model = self.0.model(tenant);
        Box::pin(async move {
            let mut model = model.await?;
            model.tools = false;
            Some(model)
        })
    }
}

/// Such a model refuses a request that offers any, and is told of none it does not have.
#[tokio::test]
async fn a_model_that_calls_no_tools_is_offered_none_and_answers() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let w = world(&test, &a).await;
    let fake = FakeProvider::new(vec![say("hi")]);
    let mut models = Source::default();
    let provider: Arc<dyn Provider> = Arc::new(Shared(fake.clone()));
    models.0.insert(a.id.to_string(), provider);
    let runner = AgentRunner::new(
        Arc::new(NoTools(models)),
        FakeExecutor::new(FakeMachineScript::default()),
        Arc::new(MemoryEventBus::new()),
    );
    runner
        .handle(context(&test, &a, &w.run).await)
        .await
        .unwrap();
    assert_eq!(state(&test, &a, &w.run).await.state, RunState::Done);
    let request = fake.requests()[0].clone();
    assert!(request.tools.is_empty());
    let prompt: String = request.system.iter().map(|b| b.text.as_str()).collect();
    assert!(
        prompt.contains("You are pear") && !prompt.contains("`remember`"),
        "{prompt}"
    );
    test.stop().await;
}

/// What the host of the gateway hears of the runs of one thread, one after another as the queue
/// would run them, with an objective in it or not.
async fn left_by(turns: Vec<Vec<Script>>, objective: bool, origin: RunOrigin) -> Vec<Ended> {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let w = world(&test, &a).await;
    if objective {
        let by = Some(&a.admin.account_id);
        test.db
            .set_objective(&a.ctx, &w.thread, &w.run.agent, "ship it", by)
            .await
            .unwrap();
    }
    if origin != RunOrigin::Message {
        test.db
            .set_run_state(&a.ctx, &w.run.id, RunState::Stopped, None)
            .await
            .unwrap();
        test.db
            .start_run(&a.ctx, &w.thread, &w.run.agent, None, 1, origin)
            .await
            .unwrap();
    }
    let mut models = Source::default();
    models.0.insert(
        a.id.to_string(),
        Arc::new(Shared(FakeProvider::new(turns))) as Arc<dyn Provider>,
    );
    let working = Working::default();
    let mut ends = working.ends();
    let runner = AgentRunner::new(
        Arc::new(models),
        FakeExecutor::new(FakeMachineScript::default()),
        Arc::new(MemoryEventBus::new()),
    )
    .with_working(working.clone());
    let queued = |runs: Vec<Run>| runs.into_iter().find(|run| run.state == RunState::Queued);
    while let Some(run) = queued(test.db.list_runs(&a.ctx, &w.thread, 50).await.unwrap()) {
        runner.handle(context(&test, &a, &run).await).await.unwrap();
    }
    drop((runner, working));
    let mut heard = Vec::new();
    while let Some(ended) = ends.next().await {
        assert_eq!(ended.name, "pear");
        assert_eq!(ended.agent, w.run.agent.to_string());
        assert_eq!(ended.thread, w.thread.to_string());
        heard.push(ended);
    }
    test.stop().await;
    heard
}

fn refused() -> Vec<Vec<Script>> {
    vec![vec![Script::Fail(LlmError::Auth)]]
}

#[tokio::test]
async fn the_host_hears_what_a_run_left_for_the_person() {
    let left = |ends: Vec<Ended>| ends.into_iter().map(|e| e.left).collect::<Vec<_>>();
    let said = left(left_by(vec![say("It is **done**.")], false, RunOrigin::Message).await);
    assert_eq!(said, [Left::Said("It is **done**.".to_owned())]);

    let question = json!({
        "question": "Ship it today?",
        "options": [{ "label": "Yes" }, { "label": "No" }]
    });
    let asks = vec![call("c1", "ask", json!({ "questions": [question] }))];
    let asked = left(left_by(asks, false, RunOrigin::Message).await);
    assert_eq!(asked, [Left::Asked("Ship it today?".to_owned())]);

    let failed = left(left_by(refused(), false, RunOrigin::Message).await);
    assert!(matches!(failed[..], [Left::Failed(_)]), "{failed:?}");
}

/// Told of each run of an objective, the person would be told of nothing but that it goes on.
#[tokio::test]
async fn the_host_hears_of_an_objective_once_it_is_over() {
    let turns = vec![
        say("on it"),
        call("c1", "complete_objective", json!({ "note": "sent" })),
        say("all done"),
    ];
    let ends = left_by(turns, true, RunOrigin::Message).await;
    let left: Vec<_> = ends.into_iter().map(|e| e.left).collect();
    assert_eq!(left, [Left::Said("all done".to_owned())]);
}

#[tokio::test]
async fn the_host_hears_no_failure_of_what_nobody_asked_for() {
    assert_eq!(left_by(refused(), false, RunOrigin::Wake).await, []);
    let failed = left_by(refused(), false, RunOrigin::Schedule).await;
    assert!(matches!(failed[..], [_]), "{failed:?}");
}
