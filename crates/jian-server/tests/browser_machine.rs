//! The `browser_*` tools against a scripted model and a real worker that holds a fake browser, as
//! the desktop app's worker holds its web view: a conversation that works on such a machine reads
//! its pages there, one without a browser falls back to the gateway's own engine, a machine of
//! another tenant is never reached, and two conversations never share a page.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_browser::act::Input;
use jian_browser::read::Evaluates;
use jian_browser::{Browser, BrowserError, Page, Session, Sessions};
use jian_core::{MessageParts, ProviderKind, ThreadKind};
use jian_llm::{LlmError, Part, Provider, Request};
use jian_server::testing::{Gateway, RealWorker, start};
use jian_server::{
    AgentRunner, JobContext, JobHandler, MemoryEventBus, Model, ModelSource, RUN_KIND, Settings,
};
use jian_store::{
    AgentId, NewAgent, NewJob, NewMessage, NewThread, Run, RunOrigin, RunState, ThreadId,
    ThreadMachine,
};
use jian_testkit::{FakeExecutor, FakeMachineScript, FakeProvider, Side, call, say};
use serde_json::{Value, json};

struct Shared(Arc<FakeProvider>);

impl Provider for Shared {
    fn stream<'a>(
        &'a self,
        request: &'a Request,
    ) -> BoxFuture<'a, Result<jian_llm::EventStream, LlmError>> {
        self.0.stream(request)
    }

    fn list_models(&self) -> BoxFuture<'_, Result<Vec<jian_core::ModelInfo>, LlmError>> {
        self.0.list_models()
    }
}

struct Source(Arc<FakeProvider>);

impl ModelSource for Source {
    fn model(&self, _: &jian_store::TenantCtx) -> BoxFuture<'_, Option<Model>> {
        let provider: Arc<dyn Provider> = Arc::new(Shared(Arc::clone(&self.0)));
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
                images: false,
            })
        })
    }
}

/// What the pages of one fake browser went through.
#[derive(Default)]
struct Seen {
    opened: Mutex<Vec<String>>,
    closed: AtomicUsize,
}

/// A browser whose pages say which browser they are in (`where_`) and where they are.
struct Fake {
    where_: &'static str,
    seen: Arc<Seen>,
}

fn fake(where_: &'static str) -> (Arc<Seen>, Arc<dyn Browser>) {
    let seen = Arc::new(Seen::default());
    let browser = Fake {
        where_,
        seen: Arc::clone(&seen),
    };
    (seen, Arc::new(browser))
}

impl Browser for Fake {
    fn engine(&self) -> &'static str {
        "fake"
    }

    fn open(&self) -> BoxFuture<'_, Result<Box<dyn Session>, BrowserError>> {
        self.open_named("")
    }

    fn open_named<'a>(
        &'a self,
        name: &'a str,
    ) -> BoxFuture<'a, Result<Box<dyn Session>, BrowserError>> {
        self.seen.opened.lock().unwrap().push(name.to_owned());
        let page: Box<dyn Session> = Box::new(FakePage {
            where_: self.where_,
            seen: Arc::clone(&self.seen),
            url: "about:blank".to_owned(),
        });
        Box::pin(async { Ok(page) })
    }
}

struct FakePage {
    where_: &'static str,
    seen: Arc<Seen>,
    url: String,
}

impl FakePage {
    fn now(&self) -> Page {
        Page {
            url: self.url.clone(),
            title: "Fake".to_owned(),
        }
    }
}

impl Evaluates for FakePage {
    fn evaluate<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<Value, BrowserError>> {
        Box::pin(async { Ok(Value::Null) })
    }
}

impl Session for FakePage {
    fn navigate<'a>(&'a mut self, url: &'a str) -> BoxFuture<'a, Result<Page, BrowserError>> {
        url.clone_into(&mut self.url);
        Box::pin(async { Ok(self.now()) })
    }

    fn page(&mut self) -> BoxFuture<'_, Result<Page, BrowserError>> {
        Box::pin(async { Ok(self.now()) })
    }

    fn evaluates(&self) -> &dyn Evaluates {
        self
    }

    fn input(&mut self, _: Input) -> BoxFuture<'_, Result<bool, BrowserError>> {
        Box::pin(async { Ok(true) })
    }

    fn dress(&mut self, _: &jian_browser::Who) {}

    fn text(&mut self) -> BoxFuture<'_, Result<String, BrowserError>> {
        Box::pin(async { Ok(format!("{} page of {}", self.where_, self.url)) })
    }

    fn screenshot(&mut self) -> BoxFuture<'_, Result<Vec<u8>, BrowserError>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn pdf(&mut self) -> BoxFuture<'_, Result<Vec<u8>, BrowserError>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn close(self: Box<Self>) -> BoxFuture<'static, ()> {
        self.seen.closed.fetch_add(1, Ordering::SeqCst);
        Box::pin(async {})
    }
}

async fn agent(gateway: &Gateway, side: &Side) -> AgentId {
    let agent = NewAgent {
        name: "Mira".to_owned(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: None,
    };
    gateway.db.create_agent(&side.ctx, &agent).await.unwrap().id
}

/// A conversation with the agent alone, told to work on `machine`.
async fn conversation(
    gateway: &Gateway,
    side: &Side,
    agent: &AgentId,
    machine: ThreadMachine,
) -> ThreadId {
    let thread = NewThread {
        kind: ThreadKind::Dm,
        title: None,
        agents: vec![agent.clone()],
    };
    let thread = gateway.db.create_thread(&side.ctx, &thread).await;
    let thread = thread.unwrap().unwrap().id;
    let told = gateway
        .db
        .set_thread_machine(&side.ctx, &thread, agent, &machine);
    told.await.unwrap();
    thread
}

/// A run someone asked for in `thread`.
async fn asked(gateway: &Gateway, side: &Side, agent: &AgentId, thread: &ThreadId) -> Run {
    let message = NewMessage {
        parts: MessageParts::text("read the page").unwrap(),
        reply_to: None,
        client_key: None,
    };
    let posted = gateway.db.post_message(&side.ctx, thread, message).await;
    let seq = posted.unwrap().unwrap().message.seq;
    let started = gateway
        .db
        .start_run(&side.ctx, thread, agent, seq, RunOrigin::Message);
    started.await.unwrap().0
}

/// A runner with a model that makes `turns`, with the machines' browsers and, when given, the
/// gateway's own engine.
fn runner(
    gateway: &Gateway,
    own: Option<Arc<Sessions>>,
    turns: Vec<Vec<jian_testkit::Script>>,
) -> (Arc<FakeProvider>, AgentRunner) {
    let model = FakeProvider::new(turns);
    let mut runner = AgentRunner::new(
        Arc::new(Source(Arc::clone(&model))),
        FakeExecutor::new(FakeMachineScript::default()),
        Arc::new(MemoryEventBus::new()),
    )
    .with_machine_browsers(gateway.state.hub.clone());
    if let Some(own) = own {
        runner = runner.with_browser(own);
    }
    (model, runner)
}

/// Runs `run` with a runner of its own.
async fn handle(
    gateway: &Gateway,
    side: &Side,
    run: &Run,
    own: Option<Arc<Sessions>>,
    turns: Vec<Vec<jian_testkit::Script>>,
) -> (Arc<FakeProvider>, RunState) {
    let (model, runner) = runner(gateway, own, turns);
    (model, run_on(gateway, side, &runner, run).await)
}

async fn run_on(gateway: &Gateway, side: &Side, runner: &AgentRunner, run: &Run) -> RunState {
    let payload = json!({ "runId": run.id });
    let job = gateway
        .db
        .enqueue_job(&side.ctx, NewJob::new(RUN_KIND, payload))
        .await
        .unwrap()
        .job;
    let context = JobContext {
        job,
        tenant: side.ctx.clone(),
        db: Arc::clone(&gateway.db),
    };
    tokio::time::timeout(Duration::from_secs(20), runner.handle(context))
        .await
        .expect("the run ended")
        .unwrap();
    let state = gateway.db.run_by_id(&side.ctx, &run.id).await;
    state.unwrap().unwrap().state
}

/// The results the model was given for its calls, as the last request carries them.
fn results(model: &FakeProvider) -> Vec<(bool, String)> {
    let requests = model.requests();
    let last = requests.last().unwrap();
    last.messages
        .iter()
        .flat_map(|message| &message.parts)
        .filter_map(|part| match part {
            Part::ToolResult { text, is_error, .. } => Some((*is_error, text.clone())),
            _ => None,
        })
        .collect()
}

async fn online(gateway: &Gateway, side: &Side) {
    let wait = tokio::time::timeout(Duration::from_secs(10), async {
        while !gateway.state.hub.is_online(&side.id, &side.machine_id()) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });
    wait.await.expect("the worker came online");
}

fn find_browser() -> Vec<jian_testkit::Script> {
    call("f", "find_tools", json!({ "queries": ["browser_open"] }))
}

fn open(url: &str) -> Vec<jian_testkit::Script> {
    call("o", "browser_open", json!({ "url": url }))
}

fn own_engine() -> (Arc<Seen>, Arc<Sessions>) {
    let (seen, browser) = fake("gateway");
    let sessions = Sessions::new(browser, Duration::from_secs(60));
    (seen, Arc::new(sessions))
}

#[tokio::test]
async fn the_browser_tools_read_a_page_on_the_machine() {
    let (gateway, tenants) = start(Settings::default()).await;
    let a = &tenants.a;
    let agent = agent(&gateway, a).await;
    let (seen, browser) = fake("machine");
    let worker = RealWorker::with_browser(&gateway.url(), &a.machine_token, Some(browser));
    online(&gateway, a).await;
    let thread = conversation(&gateway, a, &agent, ThreadMachine::Machine(a.machine_id())).await;
    let run = asked(&gateway, a, &agent, &thread).await;
    let (own_seen, own) = own_engine();
    let turns = vec![
        find_browser(),
        open("https://example.test/"),
        call("c", "browser_close", json!({})),
        say("done"),
    ];

    let (model, state) = handle(&gateway, a, &run, Some(own), turns).await;

    assert_eq!(state, RunState::Done);
    let results = results(&model);
    assert!(
        !results[0].0 && results[0].1.contains("Loaded:"),
        "{results:?}"
    );
    assert!(!results[1].0, "{results:?}");
    assert!(
        results[1]
            .1
            .contains("machine page of https://example.test/"),
        "{results:?}"
    );
    assert!(!results[2].0, "{results:?}");
    // The page opened under the name the desktop app knows the conversation by, and closed.
    assert_eq!(*seen.opened.lock().unwrap(), [format!("{agent}/{thread}")]);
    assert_eq!(seen.closed.load(Ordering::SeqCst), 1);
    assert!(own_seen.opened.lock().unwrap().is_empty());
    // The model was told where the page opens.
    let tools = &model.requests()[0].tools;
    let described = tools
        .iter()
        .find(|tool| tool.name == "browser_open")
        .unwrap();
    assert!(
        described
            .description
            .contains("computer this conversation works on")
    );
    worker.stop().await;
    gateway.stop().await;
}

#[tokio::test]
async fn the_browser_tools_use_the_gateways_engine_when_the_machine_has_no_browser() {
    let (gateway, tenants) = start(Settings::default()).await;
    let a = &tenants.a;
    let agent = agent(&gateway, a).await;
    let worker = RealWorker::start(&gateway.url(), &a.machine_token);
    online(&gateway, a).await;
    let thread = conversation(&gateway, a, &agent, ThreadMachine::Machine(a.machine_id())).await;
    let run = asked(&gateway, a, &agent, &thread).await;
    let (own_seen, own) = own_engine();

    let turns = vec![find_browser(), open("https://example.test/"), say("done")];
    let (model, state) = handle(&gateway, a, &run, Some(own), turns).await;

    assert_eq!(state, RunState::Done);
    let results = results(&model);
    assert!(
        !results[1].0 && results[1].1.contains("gateway page of"),
        "{results:?}"
    );
    assert_eq!(own_seen.opened.lock().unwrap().len(), 1);
    worker.stop().await;
    gateway.stop().await;
}

#[tokio::test]
async fn a_browser_task_never_reaches_another_tenants_machine() {
    let (gateway, tenants) = start(Settings::default()).await;
    let (a, b) = (&tenants.a, &tenants.b);
    let agent = agent(&gateway, a).await;
    let (theirs, browser) = fake("machine");
    let worker = RealWorker::with_browser(&gateway.url(), &b.machine_token, Some(browser));
    online(&gateway, b).await;
    // The conversation is told to work on the other tenant's machine, by its id.
    let thread = conversation(&gateway, a, &agent, ThreadMachine::Machine(b.machine_id())).await;
    let run = asked(&gateway, a, &agent, &thread).await;

    let turns = vec![find_browser(), open("https://example.test/"), say("done")];
    let (model, state) = handle(&gateway, a, &run, None, turns).await;

    assert_eq!(state, RunState::Done);
    let results = results(&model);
    assert!(
        !results[0].0 && results[0].1.contains("Loaded:"),
        "{results:?}"
    );
    assert!(results[1].0, "{results:?}");
    assert!(
        theirs.opened.lock().unwrap().is_empty(),
        "the other tenant's browser was used"
    );
    worker.stop().await;
    gateway.stop().await;
}

#[tokio::test]
async fn the_pages_of_two_conversations_do_not_share_a_page_on_one_machine() {
    let (gateway, tenants) = start(Settings::default()).await;
    let a = &tenants.a;
    let agent = agent(&gateway, a).await;
    let (seen, browser) = fake("machine");
    let worker = RealWorker::with_browser(&gateway.url(), &a.machine_token, Some(browser));
    online(&gateway, a).await;
    let machine = ThreadMachine::Machine(a.machine_id());
    let first = conversation(&gateway, a, &agent, machine.clone()).await;
    let second = conversation(&gateway, a, &agent, machine).await;
    let read = || call("r", "browser_read", json!({}));
    // One runner, as a gateway has: its pages outlive a run.
    let (model, runner) = runner(
        &gateway,
        None,
        vec![
            find_browser(),
            open("https://first.test/"),
            say("done"),
            find_browser(),
            open("https://second.test/"),
            read(),
            say("done"),
            read(),
            say("done"),
        ],
    );

    let run = asked(&gateway, a, &agent, &first).await;
    run_on(&gateway, a, &runner, &run).await;
    let run = asked(&gateway, a, &agent, &second).await;
    run_on(&gateway, a, &runner, &run).await;
    let second_read = results(&model);
    assert!(
        second_read
            .last()
            .unwrap()
            .1
            .contains("of https://second.test/"),
        "{second_read:?}"
    );

    // The first conversation's page is where it was left, in a later run.
    let run = asked(&gateway, a, &agent, &first).await;
    let state = run_on(&gateway, a, &runner, &run).await;

    assert_eq!(state, RunState::Done);
    let results = results(&model);
    let (error, text) = results.last().unwrap();
    assert!(
        !error && text.contains("of https://first.test/"),
        "{results:?}"
    );
    assert_eq!(
        *seen.opened.lock().unwrap(),
        [format!("{agent}/{first}"), format!("{agent}/{second}")]
    );
    worker.stop().await;
    gateway.stop().await;
}
