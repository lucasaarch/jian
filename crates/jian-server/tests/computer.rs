//! The `computer` tool against a scripted model and a helper made of `sh`: what the screen shows
//! reaches the model as a picture, and the person's Escape ends the run that uses it at once.

#![cfg(all(unix, feature = "computer-use"))]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use jian_core::{MessageParts, ProviderKind, ThreadKind, Visibility};
use jian_llm::{LlmError, Part, Provider, Request};
use jian_server::{
    AgentRunner, Computer, HelperCommand, JobContext, JobHandler, MemoryEventBus, Model,
    ModelSource, RUN_KIND,
};
use jian_store::{
    Database, DatabaseSource, NewAgent, NewJob, NewMessage, NewThread, Run, RunOrigin, RunState,
    TenantCtx, Viewer,
};
use jian_testkit::{
    FakeExecutor, FakeMachineScript, FakeProvider, Side, TestDb, TwoTenants, call, say,
};
use serde_json::json;

/// The screen is 100×50 points, shot at 200×100 pixels.
const SCREEN: &str = r#"while IFS= read -r line; do
  case "$line" in
    *'"cmd":"geometry"'*) echo '{"ok":true,"originX":0,"originY":0,"pointWidth":100,"pointHeight":50}' ;;
    *'"cmd":"screenshot"'*) echo '{"ok":true,"base64":"AAAA","widthPx":200,"heightPx":100}' ;;
    *) echo '{"ok":true}' ;;
  esac
done"#;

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
    fn model(&self, _: &TenantCtx) -> BoxFuture<'_, Option<Model>> {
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

async fn asked(test: &TestDb, side: &Side) -> Run {
    let who = Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    };
    let agent = NewAgent {
        name: "Mira".to_owned(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: Some("bot:shape=cat&color=mint".to_owned()),
        visibility: Visibility::Workspace,
        viewers: Vec::new(),
    };
    let agent = test
        .db
        .create_agent(&side.ctx, &who, &agent)
        .await
        .unwrap()
        .id;
    let thread = NewThread {
        kind: ThreadKind::Dm,
        title: None,
        members: Vec::new(),
        agents: vec![agent.clone()],
    };
    let thread = test
        .db
        .create_thread(&side.ctx, &who, &thread)
        .await
        .unwrap()
        .unwrap()
        .id;
    let message = NewMessage {
        parts: MessageParts::text("open the calculator").unwrap(),
        reply_to: None,
        client_key: None,
    };
    let posted = test
        .db
        .post_message(&side.ctx, &who, &thread, message)
        .await
        .unwrap();
    let seq = posted.unwrap().message.seq;
    let account = Some(&side.admin.account_id);
    let started = test
        .db
        .start_run(&side.ctx, &thread, &agent, account, seq, RunOrigin::Message);
    started.await.unwrap().0
}

async fn job(test: &TestDb, side: &Side, run: &Run) -> JobContext {
    let payload = json!({ "runId": run.id });
    let job = test
        .db
        .enqueue_job(&side.ctx, NewJob::new(RUN_KIND, payload))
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

fn computer() -> Arc<Computer> {
    Computer::new(HelperCommand {
        program: "/bin/sh".into(),
        args: vec!["-c".into(), SCREEN.into()],
        app: "Jian",
    })
}

fn runner(model: &Arc<FakeProvider>, computer: &Arc<Computer>) -> AgentRunner {
    let machine = FakeExecutor::new(FakeMachineScript::default());
    let events = Arc::new(MemoryEventBus::new());
    AgentRunner::new(Arc::new(Source(Arc::clone(model))), machine, events)
        .with_computer(Arc::clone(computer))
}

async fn state(test: &TestDb, side: &Side, run: &Run) -> RunState {
    test.db
        .run_by_id(&side.ctx, &run.id)
        .await
        .unwrap()
        .unwrap()
        .state
}

#[tokio::test]
async fn what_the_screen_shows_reaches_the_model_as_a_picture() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let run = asked(&test, &a).await;
    let shot = json!({ "action": "screenshot" });
    // The first call loads the tool, and the second makes it.
    let model = FakeProvider::new(vec![
        call("c1", "computer", shot.clone()),
        call("c2", "computer", shot),
        call(
            "c3",
            "computer",
            json!({ "action": "left_click", "coordinate": [10, 20] }),
        ),
        say("done"),
    ]);
    let computer = computer();
    let handler = runner(&model, &computer);
    let done = handler.handle(job(&test, &a, &run).await);
    tokio::time::timeout(Duration::from_secs(20), done)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(state(&test, &a, &run).await, RunState::Done);
    let requests = model.requests();
    let after_shot = &requests[2].messages.last().unwrap().parts;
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
    let after_click = &requests[3].messages.last().unwrap().parts;
    assert!(
        after_click
            .iter()
            .all(|part| !matches!(part, Part::Image { .. }))
    );
    assert!(after_click.iter().any(|part| matches!(
        part,
        Part::ToolResult { text, is_error: false, .. } if text == "done"
    )));
    test.stop().await;
}

#[tokio::test]
async fn escape_ends_the_run_that_uses_the_screen_and_no_other() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let run = asked(&test, &a).await;
    let wait = json!({ "action": "wait", "duration": 5 });
    let model = FakeProvider::new(vec![
        call("c1", "computer", wait.clone()),
        call("c2", "computer", wait.clone()),
        call("c3", "computer", wait),
        say("still here"),
    ]);
    let computer = computer();
    let mut uses = computer.uses();
    let handler = Arc::new(runner(&model, &computer));
    let context = job(&test, &a, &run).await;
    let working = tokio::spawn({
        let handler = Arc::clone(&handler);
        async move { handler.handle(context).await }
    });
    assert_eq!(uses.next().await, Some(true));
    let pressed = Instant::now();
    computer.interrupt();
    tokio::time::timeout(Duration::from_secs(3), working)
        .await
        .expect("the run went on")
        .unwrap()
        .unwrap();
    assert!(pressed.elapsed() < Duration::from_secs(2));
    assert_eq!(state(&test, &a, &run).await, RunState::Stopped);
    assert_eq!(uses.next().await, Some(false));

    // The next run that is asked for uses it again.
    let again = asked(&test, &a).await;
    let model = FakeProvider::new(vec![
        call("c1", "computer", json!({ "action": "screenshot" })),
        call("c2", "computer", json!({ "action": "screenshot" })),
        say("done"),
    ]);
    let handler = runner(&model, &computer);
    let done = handler.handle(job(&test, &a, &again).await);
    tokio::time::timeout(Duration::from_secs(20), done)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(state(&test, &a, &again).await, RunState::Done);
    test.stop().await;
}
