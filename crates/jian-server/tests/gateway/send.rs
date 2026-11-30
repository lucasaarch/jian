//! A message sent with the agent to answer it: one request gives the message and its run, and
//! sending it again gives the same two, whatever became of the first try.

use jian_protocol::client::{ClientRequest, DeltaPayload, Topic};
use jian_protocol::runs::RunStateView;
use jian_store::{AgentId, Run, RunOrigin, RunState, ThreadId};
use jian_testkit::Side;
use serde_json::{Value, json};

use super::accounts::{open_settings, start};
use super::support::{Client, Gateway, http_request};

async fn call(
    gateway: &Gateway,
    method: &str,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> (u16, Value) {
    let text = body.map(|b| b.to_string());
    let (status, answer) =
        http_request(gateway.addr, method, path, Some(token), text.as_deref()).await;
    (status, serde_json::from_str(&answer).unwrap_or(Value::Null))
}

/// A direct chat of the side's admin with an agent.
struct Chat<'a> {
    gateway: &'a Gateway,
    side: &'a Side,
    agent: AgentId,
    thread: ThreadId,
}

impl<'a> Chat<'a> {
    async fn open(gateway: &'a Gateway, side: &'a Side) -> Self {
        let token = side.admin_session.as_str();
        let new = json!({ "name": "pear", "visibility": "workspace" });
        let (_, agent) = call(gateway, "POST", "/v1/agents", token, Some(new)).await;
        let agent = agent["id"].as_str().unwrap().to_owned();
        let new = json!({ "kind": "dm", "agents": [agent] });
        let (_, thread) = call(gateway, "POST", "/v1/threads", token, Some(new)).await;
        Self {
            gateway,
            side,
            agent: AgentId::new(agent),
            thread: ThreadId::new(thread["id"].as_str().unwrap()),
        }
    }

    async fn post(&self, token: &str, text: &str, key: &str, agent: Option<&str>) -> (u16, Value) {
        let mut body = json!({
            "parts": [{ "type": "text", "text": text }], "replyTo": null, "clientKey": key,
        });
        if let Some(agent) = agent {
            body["runAgent"] = json!(agent);
        }
        let path = format!("/v1/threads/{}/messages", self.thread);
        call(self.gateway, "POST", &path, token, Some(body)).await
    }

    /// Sends it as the panel does.
    async fn send(&self, text: &str, key: &str) -> (u16, Value) {
        let token = self.side.admin_session.as_str();
        self.post(token, text, key, Some(self.agent.as_str())).await
    }

    async fn runs(&self) -> Vec<Run> {
        let db = &self.gateway.db;
        db.list_runs(&self.side.ctx, &self.thread, 50)
            .await
            .unwrap()
    }

    async fn messages(&self) -> usize {
        let path = format!("/v1/threads/{}/messages", self.thread);
        let (_, page) = call(self.gateway, "GET", &path, &self.side.admin_session, None).await;
        page["items"].as_array().unwrap().len()
    }

    /// How many jobs there are to run the agent, over all the test's gateway.
    async fn jobs(&self) -> usize {
        jian_testkit::job_rows(&self.gateway.url, "agent.run")
            .await
            .len()
    }

    async fn state(&self, run: &str, state: RunState) {
        let db = &self.gateway.db;
        assert!(
            db.set_run_state(&self.side.ctx, run, state, None)
                .await
                .unwrap()
        );
    }
}

fn run_of(answer: &Value) -> String {
    answer["run"]["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn one_request_gives_a_message_and_the_run_that_answers_it() {
    let (gateway, tenants) = start(open_settings()).await;
    let chat = Chat::open(&gateway, &tenants.a).await;
    let mut panel = Client::open(gateway.addr, &tenants.a.admin_session).await;
    let follow = ClientRequest::Subscribe {
        topic: Topic::Threads,
        resume: None,
    };
    panel.call(follow).await.unwrap();

    let (status, sent) = chat.send("hello", "k1").await;
    assert_eq!(status, 201, "{sent}");
    assert_eq!(sent["parts"][0]["text"], "hello");
    assert_eq!(sent["run"]["state"], "queued");
    let runs = chat.runs().await;
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].id, run_of(&sent));
    assert_eq!(Some(runs[0].trigger_seq), sent["seq"].as_i64());
    assert_eq!(
        runs[0].started_by.as_ref(),
        Some(&tenants.a.admin.account_id)
    );
    assert_eq!(chat.jobs().await, 1);

    // What the panel hears of it, in the order it happened.
    let mut heard = Vec::new();
    for _ in 0..3 {
        heard.push(match panel.delta().await.payload {
            DeltaPayload::MessageCreated(_) => "message",
            DeltaPayload::RunUpdated(run) if run.state == RunStateView::Queued => "run",
            DeltaPayload::ThreadUpdated(_) => "thread",
            other => panic!("not expected: {other:?}"),
        });
    }
    assert_eq!(heard, ["message", "run", "thread"]);

    // Without an agent it is a message and nothing else, as before.
    let token = tenants.a.admin_session.as_str();
    let (status, plain) = chat.post(token, "just saying", "k2", None).await;
    assert_eq!((status, &plain["run"]), (201, &Value::Null));
    assert_eq!(chat.runs().await.len(), 1);
    gateway.stop().await;
}

#[tokio::test]
async fn sent_again_with_its_key_a_message_is_one_and_so_is_its_run() {
    let (gateway, tenants) = start(open_settings()).await;
    let chat = Chat::open(&gateway, &tenants.a).await;
    // All at once, as no answer came and it was pressed again and again.
    let sent = futures_util::future::join_all((0..8).map(|_| chat.send("hello", "k1"))).await;
    let run = run_of(&sent[0].1);
    assert_eq!(sent.iter().filter(|(status, _)| *status == 201).count(), 1);
    for (status, answer) in &sent {
        assert!(matches!(status, 200 | 201), "{answer}");
        assert_eq!(run_of(answer), run);
    }
    assert_eq!((chat.messages().await, chat.runs().await.len()), (1, 1));
    assert_eq!(chat.jobs().await, 1);

    // And after it was answered, however that ended.
    chat.state(&run, RunState::Done).await;
    for state in [RunState::Done, RunState::Failed, RunState::Stopped] {
        let key = format!("after {state:?}");
        let (_, first) = chat.send("once more", &key).await;
        chat.state(&run_of(&first), state).await;
        let before = chat.runs().await.len();
        let (status, again) = chat.send("once more", &key).await;
        assert_eq!((status, run_of(&again)), (200, run_of(&first)));
        assert_eq!(again["run"]["state"], format!("{state:?}").to_lowercase());
        assert_eq!(chat.runs().await.len(), before);
    }
    gateway.stop().await;
}

#[tokio::test]
async fn sent_again_a_message_is_given_what_the_first_try_did_not_come_to() {
    let (gateway, tenants) = start(open_settings()).await;
    let chat = Chat::open(&gateway, &tenants.a).await;
    let token = tenants.a.admin_session.as_str();
    // The gateway went away between the message and its run.
    let (status, _) = chat.post(token, "hello", "k1", None).await;
    assert_eq!(status, 201);
    let (status, again) = chat.send("hello", "k1").await;
    assert_eq!(status, 200);
    chat.state(&run_of(&again), RunState::Done).await;

    // Or between the run and its job: nothing would ever take it, nor another be made.
    let (_, posted) = chat.post(token, "and this?", "k2", None).await;
    let seq = posted["seq"].as_i64().unwrap();
    let (run, made) = gateway
        .db
        .start_run(
            &tenants.a.ctx,
            &chat.thread,
            &chat.agent,
            None,
            seq,
            RunOrigin::Message,
        )
        .await
        .unwrap();
    assert!(made);
    let jobs = chat.jobs().await;
    let (_, again) = chat.send("and this?", "k2").await;
    assert_eq!(run_of(&again), run.id);
    assert_eq!(chat.jobs().await, jobs + 1);
    // Asked for by itself it is the same, and once is enough.
    let path = format!("/v1/threads/{}/runs", chat.thread);
    let body = json!({ "agentId": chat.agent.as_str() });
    let (status, asked) = call(&gateway, "POST", &path, token, Some(body)).await;
    assert_eq!((status, asked["id"].as_str()), (200, Some(run.id.as_str())));
    assert_eq!(chat.jobs().await, jobs + 1);
    gateway.stop().await;
}

#[tokio::test]
async fn a_message_for_an_agent_at_work_is_answered_by_the_run_that_reads_it() {
    let (gateway, tenants) = start(open_settings()).await;
    let chat = Chat::open(&gateway, &tenants.a).await;
    let (_, first) = chat.send("hello", "k1").await;
    let working = run_of(&first);
    let db = &gateway.db;
    assert!(db.claim_run(&tenants.a.ctx, &working).await.unwrap());

    // It joins what is at work, and that run reads it before it ends.
    let (_, joined) = chat.send("one more thing", "k2").await;
    assert_eq!(run_of(&joined), working);
    let seq = joined["seq"].as_i64().unwrap();
    db.record_run_step(&tenants.a.ctx, &working, 1, seq)
        .await
        .unwrap();
    chat.state(&working, RunState::Done).await;
    let (_, again) = chat.send("one more thing", "k2").await;
    assert_eq!(run_of(&again), working);
    assert_eq!(chat.runs().await.len(), 1);

    // It joins one that ends without reading it: sent again, it is given a run of its own.
    let (_, third) = chat.send("and?", "k3").await;
    let working = run_of(&third);
    assert!(db.claim_run(&tenants.a.ctx, &working).await.unwrap());
    let (_, late) = chat.send("too late", "k4").await;
    assert_eq!(run_of(&late), working);
    chat.state(&working, RunState::Done).await;
    let (_, again) = chat.send("too late", "k4").await;
    assert_ne!(run_of(&again), working);
    assert_eq!(again["run"]["state"], "queued");
    gateway.stop().await;
}

#[tokio::test]
async fn a_message_for_an_agent_that_is_not_there_writes_nothing_and_starts_nothing() {
    let (gateway, tenants) = start(open_settings()).await;
    for (actor, victim) in tenants.crossings() {
        let chat = Chat::open(&gateway, victim).await;
        let theirs = Chat::open(&gateway, actor).await;
        let agent = Some(chat.agent.as_str());
        // The victim's thread, as the actor, and as a member of the victim's outside it.
        for token in [&actor.admin_session, &victim.member_session] {
            let (status, answer) = chat.post(token, "hi", "k1", agent).await;
            assert_eq!(status, 404, "{answer}");
        }
        // The actor's own thread with the victim's agent, with one that is not in it, with none.
        let outside = Chat::open(&gateway, actor).await;
        for agent in [chat.agent.as_str(), outside.agent.as_str(), "agt_none"] {
            let token = actor.admin_session.as_str();
            let (status, answer) = theirs.post(token, "hi", "k1", Some(agent)).await;
            assert_eq!(status, 400, "{answer}");
        }
        for untouched in [&chat, &theirs, &outside] {
            assert_eq!(untouched.messages().await, 0);
            assert!(untouched.runs().await.is_empty());
        }
    }
    assert!(
        jian_testkit::job_rows(&gateway.url, "agent.run")
            .await
            .is_empty()
    );
    gateway.stop().await;
}
