//! The `computer` tool against a scripted model and a fake worker: the screen of the machine the
//! conversation works on reaches the model as a picture, only that machine of that tenant is asked,
//! the pointer leaves when the run ends, and the person taking the computer back ends the run.

#![cfg(feature = "machines")]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::SinkExt;
use futures_util::future::BoxFuture;
use jian_core::{MessageParts, ProviderKind, ThreadKind};
use jian_llm::{LlmError, Part, Provider, Request};
use jian_protocol::machine::{
    ComputerAction, ComputerOutcome, ComputerTask, GatewayMessage, TaskResult, TaskSpec,
    WorkerMessage,
};
use jian_server::testing::{Gateway, RawWorker, start};
use jian_server::{
    AgentRunner, JobContext, JobHandler, MemoryEventBus, Model, ModelSource, RUN_KIND, Settings,
};
use jian_store::{
    AgentId, NewAgent, NewJob, NewMessage, NewThread, Run, RunOrigin, RunState, ThreadMachine,
};
use jian_testkit::{FakeExecutor, FakeMachineScript, FakeProvider, Side, call, say};
use serde_json::json;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;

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
                images: true,
            })
        })
    }
}

/// What a worker says to an action: a 200×100 picture for a screenshot, and `done` for the rest.
fn answer(task: &ComputerTask, id: &str, cancelled: bool) -> TaskResult {
    if cancelled {
        return TaskResult {
            id: id.into(),
            cancelled: true,
            ..TaskResult::default()
        };
    }
    let shot = task.action == ComputerAction::Screenshot;
    TaskResult {
        id: id.into(),
        exit_code: Some(0),
        stdout: if shot {
            "AAAA".to_owned()
        } else {
            String::new()
        },
        computer: Some(ComputerOutcome {
            ok: true,
            width_px: shot.then_some(200),
            height_px: shot.then_some(100),
            ..ComputerOutcome::default()
        }),
        ..TaskResult::default()
    }
}

/// A machine's worker that only is a socket: it keeps every computer task it is sent, in order,
/// and answers each as the person at that computer would. With `interrupted`, that is a click
/// that the person ended by taking the computer back.
struct Screen {
    seen: Arc<Mutex<Vec<ComputerTask>>>,
    serving: JoinHandle<()>,
}

impl Screen {
    fn serve(mut worker: RawWorker, interrupted: Option<ComputerAction>) -> Self {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&seen);
        let serving = tokio::spawn(async move {
            loop {
                let GatewayMessage::Task(task) = worker.next().await else {
                    continue;
                };
                let TaskSpec::Computer(action) = task.spec else {
                    continue;
                };
                let cancelled = interrupted == Some(action.action);
                let result = answer(&action, task.id.as_str(), cancelled);
                kept.lock().unwrap().push(action);
                let text = serde_json::to_string(&WorkerMessage::Result(result)).unwrap();
                worker.socket.send(Message::text(text)).await.unwrap();
            }
        });
        Self { seen, serving }
    }

    fn tasks(&self) -> Vec<ComputerTask> {
        self.seen.lock().unwrap().clone()
    }

    fn actions(&self) -> Vec<ComputerAction> {
        self.tasks().iter().map(|task| task.action).collect()
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        self.serving.abort();
    }
}

async fn agent(gateway: &Gateway, side: &Side) -> AgentId {
    let agent = NewAgent {
        name: "Mira".to_owned(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: Some("bot:shape=cat&color=mint".to_owned()),
    };
    gateway.db.create_agent(&side.ctx, &agent).await.unwrap().id
}

/// A run for the agent in a conversation with it alone, told to work on `machine`.
async fn asked(gateway: &Gateway, side: &Side, agent: &AgentId, machine: ThreadMachine) -> Run {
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
    let message = NewMessage {
        parts: MessageParts::text("open the calculator").unwrap(),
        reply_to: None,
        client_key: None,
    };
    let posted = gateway.db.post_message(&side.ctx, &thread, message).await;
    let seq = posted.unwrap().unwrap().message.seq;
    let started = gateway
        .db
        .start_run(&side.ctx, &thread, agent, seq, RunOrigin::Message);
    started.await.unwrap().0
}

/// Runs `run` with a model that makes `turns`, on the screens of the gateway's machines.
async fn handle(
    gateway: &Gateway,
    side: &Side,
    run: &Run,
    turns: Vec<Vec<jian_testkit::Script>>,
) -> (Arc<FakeProvider>, RunState) {
    let model = FakeProvider::new(turns);
    let runner = AgentRunner::new(
        Arc::new(Source(Arc::clone(&model))),
        FakeExecutor::new(FakeMachineScript::default()),
        Arc::new(MemoryEventBus::new()),
    )
    .with_machine_screens(gateway.state.hub.clone());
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
    (model, state.unwrap().unwrap().state)
}

fn shots() -> Vec<Vec<jian_testkit::Script>> {
    vec![
        call("c1", "computer", json!({ "action": "screenshot" })),
        say("done"),
    ]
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

const SCREEN: [&str; 1] = ["computer-linux"];

#[tokio::test]
async fn a_screenshot_reaches_the_model_from_a_remote_machine() {
    let (gateway, tenants) = start(Settings::default()).await;
    let a = &tenants.a;
    let agent = agent(&gateway, a).await;
    let worker = RawWorker::welcomed(gateway.addr, &a.machine_token, &SCREEN).await;
    let screen = Screen::serve(worker, None);
    let run = asked(&gateway, a, &agent, ThreadMachine::Machine(a.machine_id())).await;
    let click = json!({ "action": "left_click", "coordinate": [10, 20] });
    let shot = json!({ "action": "screenshot" });
    let turns = vec![
        call("c1", "computer", shot),
        call("c2", "computer", click),
        say("done"),
    ];

    let (model, state) = handle(&gateway, a, &run, turns).await;

    assert_eq!(state, RunState::Done);
    let requests = model.requests();
    let after_shot = &requests[1].messages.last().unwrap().parts;
    assert!(
        after_shot.iter().any(|part| matches!(
            part,
            Part::ToolResult { text, is_error: false, .. } if text.starts_with("200x100 pixels")
        )),
        "{after_shot:?}"
    );
    assert!(after_shot.iter().any(|part| matches!(
        part,
        Part::Image { media_type, data } if media_type == "image/jpeg" && data == "AAAA"
    )));
    let after_click = &requests[2].messages.last().unwrap().parts;
    assert!(
        after_click
            .iter()
            .all(|part| !matches!(part, Part::Image { .. }))
    );
    assert!(after_click.iter().any(|part| matches!(
        part,
        Part::ToolResult { text, is_error: false, .. } if text == "done"
    )));
    // The machine saw the agent's seat, with its name, and the click where the model aimed.
    let tasks = screen.tasks();
    assert_eq!(tasks[1].coordinate, Some([10, 20]));
    let seat = tasks[0].session.as_ref().unwrap();
    assert_eq!(seat.id.as_str(), format!("{agent}/{}", run.thread));
    assert_eq!(seat.name, "Mira");
    gateway.stop().await;
}

#[tokio::test]
async fn the_computer_tool_is_not_offered_when_the_machine_has_no_screen() {
    let (gateway, tenants) = start(Settings::default()).await;
    let a = &tenants.a;
    let agent = agent(&gateway, a).await;
    let worker = RawWorker::welcomed(gateway.addr, &a.machine_token, &["shell", "files"]).await;
    let screen = Screen::serve(worker, None);
    let run = asked(&gateway, a, &agent, ThreadMachine::Machine(a.machine_id())).await;

    let (model, state) = handle(&gateway, a, &run, shots()).await;

    assert_eq!(state, RunState::Done);
    assert!(results(&model).iter().all(|(error, _)| *error));
    assert!(screen.actions().is_empty());
    gateway.stop().await;
}

#[tokio::test]
async fn a_computer_task_never_reaches_another_tenants_machine() {
    let (gateway, tenants) = start(Settings::default()).await;
    let (a, b) = (&tenants.a, &tenants.b);
    let agent = agent(&gateway, a).await;
    let ours = Screen::serve(
        RawWorker::welcomed(gateway.addr, &a.machine_token, &SCREEN).await,
        None,
    );
    let theirs = Screen::serve(
        RawWorker::welcomed(gateway.addr, &b.machine_token, &SCREEN).await,
        None,
    );
    // The conversation is told to work on the other tenant's machine, by its id.
    let run = asked(&gateway, a, &agent, ThreadMachine::Machine(b.machine_id())).await;

    let (model, state) = handle(&gateway, a, &run, shots()).await;

    assert_eq!(state, RunState::Done);
    assert!(results(&model).iter().all(|(error, _)| *error));
    assert!(
        theirs.actions().is_empty(),
        "the other tenant's screen was used"
    );
    assert!(ours.actions().is_empty());
    gateway.stop().await;
}

#[tokio::test]
async fn the_run_ending_releases_the_remote_seat() {
    let (gateway, tenants) = start(Settings::default()).await;
    let a = &tenants.a;
    let agent = agent(&gateway, a).await;
    let worker = RawWorker::welcomed(gateway.addr, &a.machine_token, &SCREEN).await;
    let screen = Screen::serve(worker, None);
    let machine = ThreadMachine::Machine(a.machine_id());

    // A run that never touched the screen leaves nothing there to take away.
    let idle = asked(&gateway, a, &agent, machine.clone()).await;
    handle(&gateway, a, &idle, vec![say("done")]).await;
    assert!(screen.actions().is_empty());

    let run = asked(&gateway, a, &agent, machine).await;
    let (_, state) = handle(&gateway, a, &run, shots()).await;

    assert_eq!(state, RunState::Done);
    let tasks = screen.tasks();
    assert_eq!(
        screen.actions(),
        [ComputerAction::Screenshot, ComputerAction::EndSession]
    );
    let seat = |task: &ComputerTask| task.session.as_ref().map(|seat| seat.id.clone());
    assert_eq!(seat(&tasks[1]), seat(&tasks[0]));
    gateway.stop().await;
}

#[tokio::test]
async fn an_interrupt_on_the_machine_ends_the_action_with_the_interrupted_code() {
    let (gateway, tenants) = start(Settings::default()).await;
    let a = &tenants.a;
    let agent = agent(&gateway, a).await;
    let worker = RawWorker::welcomed(gateway.addr, &a.machine_token, &SCREEN).await;
    // The person presses Escape while the click is on: the worker ends it as cancelled.
    let screen = Screen::serve(worker, Some(ComputerAction::LeftClick));
    let run = asked(&gateway, a, &agent, ThreadMachine::Machine(a.machine_id())).await;
    let click = json!({ "action": "left_click", "coordinate": [10, 20] });
    let turns = vec![
        call("c1", "computer", click.clone()),
        call("c2", "computer", click),
        say("still here"),
    ];

    let (_, state) = handle(&gateway, a, &run, turns).await;

    // The run ends there, and does not try again; the pointer leaves the screen.
    assert_eq!(state, RunState::Stopped);
    assert_eq!(
        screen.actions(),
        [ComputerAction::LeftClick, ComputerAction::EndSession]
    );
    gateway.stop().await;
}
