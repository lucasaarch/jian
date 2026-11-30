//! The text of an answer on its way to the people of the thread while the agent writes it: each
//! piece reaches who sees the thread now, and costs no read of who that is.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_core::{MessageParts, ProviderKind, ThreadKind, Visibility};
use jian_llm::Event;
use jian_protocol::client::{DeltaPayload, Topic};
use jian_server::{
    AgentRunner, EventBus, JobContext, JobHandler, MemoryEventBus, Model, ModelSource, RUN_KIND,
    Subscription,
};
use jian_store::{
    AccountId, Database, NewAgent, NewJob, NewMessage, NewThread, RunOrigin, TenantCtx, ThreadId,
    Viewer, Who,
};
use jian_testkit::{
    FakeExecutor, FakeMachineScript, FakeProvider, Gate, Script, Side, TestDatabase, TwoTenants,
    Withheld, say,
};
use serde_json::json;

struct One(Arc<FakeProvider>);

struct Shared(Arc<FakeProvider>);

impl jian_llm::Provider for Shared {
    fn stream<'a>(
        &'a self,
        request: &'a jian_llm::Request,
    ) -> BoxFuture<'a, Result<jian_llm::EventStream, jian_llm::LlmError>> {
        self.0.stream(request)
    }

    fn list_models(&self) -> BoxFuture<'_, Result<Vec<jian_core::ModelInfo>, jian_llm::LlmError>> {
        self.0.list_models()
    }
}

impl ModelSource for One {
    fn model(&self, _: &TenantCtx) -> BoxFuture<'_, Option<Model>> {
        let provider = Arc::new(Shared(self.0.clone()));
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
                compact_at: None,
            })
        })
    }
}

/// A run that writes `first`, waits at the gate, writes `second` and ends.
struct Writing {
    db: Arc<Database>,
    home: TestDatabase,
    side: Side,
    thread: ThreadId,
    gate: Gate,
    admin: Subscription,
    member: Subscription,
    /// Only held: the feeds end with it.
    _bus: Arc<dyn EventBus>,
}

fn viewer(side: &Side) -> Viewer {
    Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    }
}

/// Long enough to be sent on by itself, whatever else is held back to be sent together.
fn piece(word: &str) -> String {
    word.repeat(300)
}

async fn writing() -> Writing {
    let home = TestDatabase::create(env!("CARGO_TARGET_TMPDIR")).await;
    let db = Database::open(jian_store::DatabaseSource::External(home.url.clone()))
        .await
        .unwrap()
        .with_master_keys(jian_testkit::master_keys());
    db.migrate().await.unwrap();
    let db = Arc::new(db);
    let side = TwoTenants::seed(&db).await.a;
    let new = NewAgent {
        name: "pear".to_owned(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: None,
        visibility: Visibility::Workspace,
        viewers: Vec::new(),
    };
    let who = viewer(&side);
    let agent = db.create_agent(&side.ctx, &who, &new).await.unwrap().id;
    let new = NewThread {
        kind: ThreadKind::Group,
        title: None,
        members: vec![side.member.account_id.clone()],
        agents: vec![agent.clone()],
    };
    let made = db.create_thread(&side.ctx, &who, &new).await.unwrap();
    let thread = made.unwrap().id;
    let new = NewMessage {
        parts: MessageParts::text("hello").unwrap(),
        reply_to: None,
        client_key: None,
    };
    let posted = db.post_message(&side.ctx, &who, &thread, new).await;
    let seq = posted.unwrap().unwrap().message.seq;
    let (run, _) = db
        .start_run(&side.ctx, &thread, &agent, None, seq, RunOrigin::Message)
        .await
        .unwrap();

    let gate = Gate::new();
    let mut turn = vec![
        Script::Event(Event::Text(piece("a"))),
        Script::Gate(gate.clone()),
        Script::Event(Event::Text(piece("b"))),
    ];
    turn.extend(say("."));
    let bus: Arc<dyn EventBus> = Arc::new(MemoryEventBus::new());
    let hear = async |who: &AccountId| {
        bus.subscribe_scoped(&side.id, Topic::Threads, Some(who.as_str()), None)
            .await
    };
    let admin = hear(&side.admin.account_id).await;
    let member = hear(&side.member.account_id).await;
    let handler = AgentRunner::new(
        Arc::new(One(FakeProvider::new(vec![turn]))),
        FakeExecutor::new(FakeMachineScript::default()),
        bus.clone(),
    );
    let job = NewJob::new(RUN_KIND, json!({ "runId": run.id }));
    let context = JobContext {
        job: db.enqueue_job(&side.ctx, job).await.unwrap().job,
        tenant: side.ctx.clone(),
        db: db.clone(),
    };
    tokio::spawn(async move { handler.handle(context).await });
    gate.reached.notified().await;
    Writing {
        db,
        home,
        side,
        thread,
        gate,
        admin,
        member,
        _bus: bus,
    }
}

/// Whether a piece of text of `word`s comes within `wait`.
async fn comes(feed: &mut Subscription, word: char, wait: Duration) -> bool {
    tokio::time::timeout(wait, async {
        loop {
            if let DeltaPayload::RunDelta(delta) = feed.live.recv().await.unwrap().payload
                && delta.text.contains(word)
            {
                return;
            }
        }
    })
    .await
    .is_ok()
}

const SOON: Duration = Duration::from_secs(5);

#[tokio::test]
async fn a_piece_that_follows_another_reads_nothing_of_who_is_in_the_thread() {
    let mut w = writing().await;
    assert!(comes(&mut w.admin, 'a', SOON).await && comes(&mut w.member, 'a', SOON).await);
    let withheld = Withheld::table(&w.home.url, &w.side.ctx, "thread_participants").await;
    w.gate.release.notify_one();
    let at_once = Duration::from_millis(150);
    assert!(comes(&mut w.admin, 'b', at_once).await && comes(&mut w.member, 'b', at_once).await);
    withheld.release().await;
    w.home.remove().await;
}

#[tokio::test]
async fn a_member_taken_out_in_the_middle_of_an_answer_hears_none_of_the_rest() {
    let mut w = writing().await;
    assert!(comes(&mut w.admin, 'a', SOON).await && comes(&mut w.member, 'a', SOON).await);
    let leaving = Who::Member(w.side.member.account_id.clone());
    let done =
        w.db.remove_participant(&w.side.ctx, &viewer(&w.side), &w.thread, &leaving)
            .await;
    assert!(done.unwrap());
    w.gate.release.notify_one();
    assert!(comes(&mut w.admin, 'b', SOON).await);
    assert!(!comes(&mut w.member, 'b', Duration::from_millis(300)).await);
    w.home.remove().await;
}
