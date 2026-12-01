//! Where an agent's runs execute: the choice route, and the executor that applies it: the
//! gateway's own machine only where the deploy allows it, a connected machine through the hub,
//! and never another workspace's machine.

use std::time::Duration;

use jian_core::ThreadKind;
use jian_exec::{Executor, Scope};
use jian_server::{AgentMachines, Settings};
use jian_store::{AgentId, MachineId, NewThread, ThreadId, ThreadMachine, Viewer};
use jian_testkit::Side;
use serde_json::{Value, json};

use super::accounts::{open_settings, start};
use super::support::{Gateway, RawWorker, RealWorker, WAIT, http_request};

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

pub(super) async fn agent_of(gateway: &Gateway, side: &Side) -> AgentId {
    let (status, agent) = call(
        gateway,
        "POST",
        "/v1/agents",
        &side.admin_session,
        Some(json!({ "name": "runner", "visibility": "workspace" })),
    )
    .await;
    assert!(matches!(status, 200 | 201), "{agent}");
    AgentId::new(agent["id"].as_str().unwrap())
}

/// A run of the agent in a conversation of its maker's with it.
pub(super) async fn scope(gateway: &Gateway, side: &Side, agent: &AgentId) -> Scope {
    let by = Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    };
    let new = NewThread {
        kind: ThreadKind::Dm,
        title: None,
        members: Vec::new(),
        agents: vec![agent.clone()],
    };
    let thread = gateway.db.create_thread(&side.ctx, &by, &new).await;
    Scope {
        tenant: side.id.to_string(),
        agent: agent.to_string(),
        run: "r1".to_owned(),
        thread: thread.unwrap().unwrap().id.to_string(),
        confined: false,
    }
}

pub(super) async fn choose(gateway: &Gateway, side: &Side, scope: &Scope, choice: ThreadMachine) {
    let (thread, agent) = (
        ThreadId::new(scope.thread.clone()),
        AgentId::new(scope.agent.clone()),
    );
    let told = gateway
        .db
        .set_thread_machine(&side.ctx, &thread, &agent, &choice);
    told.await.unwrap();
}

async fn open_error(executor: &AgentMachines, scope: &Scope) -> String {
    match executor.open(scope).await {
        Ok(_) => panic!("a machine opened"),
        Err(error) => error.to_string(),
    }
}

pub(super) async fn online(gateway: &Gateway, side: &Side) {
    let deadline = tokio::time::Instant::now() + WAIT;
    while !gateway.state.hub.is_online(&side.id, &side.machine_id()) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the worker never came online"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The path of a file in `dir`, absolute, as a machine's file tools want it.
fn file_in(dir: &tempfile::TempDir, name: &str) -> String {
    dir.path().join(name).to_str().unwrap().to_owned()
}

#[tokio::test]
async fn where_an_agent_works_is_said_by_its_maker_and_is_out_of_reach_of_another_tenant() {
    let (gateway, tenants) = start(open_settings()).await;
    let (a, b) = (&tenants.a, &tenants.b);
    let agent = agent_of(&gateway, a).await;
    let mine = scope(&gateway, a, &agent).await;
    let path = |thread: &str| format!("/v1/threads/{thread}/agents/{agent}/machine");
    let own = || json!({ "machine": a.machine.id });
    let said = async || {
        let thread = ThreadId::new(mine.thread.clone());
        gateway
            .db
            .thread_machine(&a.ctx, &thread, &agent)
            .await
            .unwrap()
    };
    let put = async |path: &str, token: &str, body: Value| {
        call(&gateway, "PUT", path, token, Some(body)).await
    };

    assert_eq!(said().await, None);
    let (status, answer) = put(&path(&mine.thread), &a.admin_session, own()).await;
    assert_eq!(status, 204, "{answer}");
    assert_eq!(said().await, Some(ThreadMachine::Machine(a.machine_id())));

    // Nothing that is not the workspace's, nor the gateway's own where the build has none.
    for machine in [b.machine.id.as_str(), "mch_never", ""] {
        let body = json!({ "machine": machine });
        let (status, answer) = put(&path(&mine.thread), &a.admin_session, body).await;
        assert_eq!(status, 400, "{machine}: {answer}");
    }
    let gateways = json!({ "machine": "gateway" });
    let (status, _) = put(&path(&mine.thread), &a.admin_session, gateways).await;
    assert_eq!(
        status,
        if cfg!(feature = "local-process") {
            204
        } else {
            400
        }
    );
    put(&path(&mine.thread), &a.admin_session, own()).await;

    // Whoever is not in the conversation finds none, in the workspace and out of it.
    for outsider in [&a.peer_session, &b.admin_session, &b.member_session] {
        assert_eq!(put(&path(&mine.thread), outsider, own()).await.0, 404);
    }
    // Somebody else's conversation with it is not theirs to move, and a conversation with somebody
    // else in it is nobody's: what they write would be done on that machine.
    let theirs = call(
        &gateway,
        "POST",
        "/v1/threads",
        &a.peer_session,
        Some(json!({ "kind": "dm", "agents": [agent.to_string()] })),
    )
    .await
    .1;
    let theirs = path(theirs["id"].as_str().unwrap());
    assert_eq!(put(&theirs, &a.peer_session, own()).await.0, 403);
    let shared = call(
        &gateway,
        "POST",
        "/v1/threads",
        &a.admin_session,
        Some(json!({
            "kind": "group",
            "members": [a.peer.account_id.to_string()],
            "agents": [agent.to_string()],
        })),
    )
    .await
    .1;
    let shared = path(shared["id"].as_str().unwrap());
    assert_eq!(put(&shared, &a.admin_session, own()).await.0, 403);
    // The refusals changed nothing.
    assert_eq!(said().await, Some(ThreadMachine::Machine(a.machine_id())));
    gateway.stop().await;
}

/// A run moves, and so does its conversation, and no other one.
#[tokio::test]
async fn a_run_sees_what_is_on_and_moves_its_own_conversation_there() {
    let (gateway, tenants) = start(open_settings()).await;
    let (a, b) = (&tenants.a, &tenants.b);
    let agent = agent_of(&gateway, a).await;
    let here = scope(&gateway, a, &agent).await;
    let elsewhere = scope(&gateway, a, &agent).await;
    let work = tempfile::tempdir().unwrap();
    let executor = AgentMachines::from_settings(
        gateway.db.clone(),
        gateway.state.hub.clone(),
        &gateway.state.settings,
        work.path(),
    );
    let own = usize::from(cfg!(feature = "local-process"));
    let places = async |scope: &Scope| executor.places(scope).await;

    // Off, a machine is none to work on; but that there is one is known, on or off.
    assert_eq!(places(&here).await.len(), own);
    assert_eq!(executor.several(&here).await, own == 1);
    assert!(
        executor
            .use_place(&here, a.machine.id.as_str())
            .await
            .is_err()
    );

    let worker = RealWorker::start(&gateway.url(), &a.machine_token);
    online(&gateway, a).await;
    let seen = places(&here).await;
    assert_eq!(seen.len(), own + 1);
    let machine = seen.last().unwrap();
    assert_eq!(machine.id, a.machine.id);
    // With nowhere else to work the only machine there is needs no choosing.
    assert_eq!(machine.current, own == 0);

    executor
        .use_place(&here, a.machine.id.as_str())
        .await
        .unwrap();
    assert!(places(&here).await.last().unwrap().current);
    assert_eq!(places(&elsewhere).await.last().unwrap().current, own == 0);
    let opened = executor.open(&here).await.unwrap();
    let said = opened.shell("echo moved", 20_000).await.unwrap();
    assert!(said.output.contains("moved"));

    // Another workspace's machine is on too, and is none of these.
    let _theirs = RawWorker::welcomed(gateway.addr, &b.machine_token, &["shell"]).await;
    assert_eq!(places(&here).await.len(), own + 1);
    assert!(
        executor
            .use_place(&here, b.machine.id.as_str())
            .await
            .is_err()
    );
    worker.stop().await;
    gateway.stop().await;
}

#[tokio::test]
async fn a_run_reaches_the_machine_its_agent_chose_and_never_another_tenants() {
    let (gateway, tenants) = start(open_settings()).await;
    let (a, b) = (&tenants.a, &tenants.b);
    let agent = agent_of(&gateway, a).await;
    let executor = AgentMachines::new(gateway.db.clone(), gateway.state.hub.clone(), None);
    let scope = scope(&gateway, a, &agent).await;

    // Chosen but not connected: a clear refusal, not a hang.
    choose(&gateway, a, &scope, ThreadMachine::Machine(a.machine_id())).await;
    assert!(open_error(&executor, &scope).await.contains("offline"));

    // Connected: the shell and the files are the worker's.
    let worker = RealWorker::start(&gateway.url(), &a.machine_token);
    online(&gateway, a).await;
    let machine = executor.open(&scope).await.unwrap();
    let said = machine.shell("echo from-the-worker", 20_000).await.unwrap();
    assert_eq!(said.exit_code, Some(0));
    assert!(said.output.contains("from-the-worker"), "{}", said.output);
    let failed = machine.shell("exit 4", 20_000).await.unwrap();
    assert_eq!(failed.exit_code, Some(4));
    let dir = tempfile::tempdir().unwrap();
    let file = file_in(&dir, "note.txt");
    machine.write_file(&file, "one").await.unwrap();
    assert_eq!(machine.read_file(&file).await.unwrap(), "one");
    machine.write_file(&file, "two").await.unwrap();
    assert_eq!(machine.read_file(&file).await.unwrap(), "two");
    let refused = machine.read_file("relative.txt").await.unwrap_err();
    assert!(!refused.to_string().is_empty());

    // B's machine is connected too. A's agent, told to use it, reaches nothing of B: the
    // machine is not in A's workspace, and the hub keys connections by tenant.
    let mut theirs = RawWorker::welcomed(gateway.addr, &b.machine_token, &["shell"]).await;
    choose(&gateway, a, &scope, ThreadMachine::Machine(b.machine_id())).await;
    assert!(
        open_error(&executor, &scope)
            .await
            .contains("no longer exists")
    );
    // The same through a scope that names B's workspace with A's agent.
    let crossed = Scope {
        tenant: b.id.to_string(),
        ..scope.clone()
    };
    assert!(executor.open(&crossed).await.is_err());
    assert!(
        tokio::time::timeout(Duration::from_millis(500), theirs.next())
            .await
            .is_err(),
        "B's worker was sent something"
    );

    // A machine that is gone is said to be gone.
    choose(
        &gateway,
        a,
        &scope,
        ThreadMachine::Machine(MachineId::new("mch_never")),
    )
    .await;
    assert!(
        open_error(&executor, &scope)
            .await
            .contains("no longer exists")
    );
    worker.stop().await;
    gateway.stop().await;
}

#[tokio::test]
async fn the_gateways_own_machine_runs_only_where_the_deploy_allows_it() {
    // Allowed: no choice means the gateway's machine, in a folder of the agent's own.
    let (gateway, tenants) = start(open_settings()).await;
    let a = &tenants.a;
    let agent = agent_of(&gateway, a).await;
    let work = tempfile::tempdir().unwrap();
    let allowed = AgentMachines::from_settings(
        gateway.db.clone(),
        gateway.state.hub.clone(),
        &gateway.state.settings,
        work.path(),
    );
    let folder = work.path().join(a.id.as_str()).join(agent.as_str());
    if cfg!(feature = "local-process") {
        let machine = allowed
            .open(&scope(&gateway, a, &agent).await)
            .await
            .unwrap();
        machine.write_file("here.txt", "x").await.unwrap();
        assert_eq!(machine.read_file("here.txt").await.unwrap(), "x");
        let listed = machine.shell("echo ok", 20_000).await.unwrap();
        assert_eq!(listed.exit_code, Some(0));
        assert!(folder.join("here.txt").exists());
    } else {
        assert!(
            open_error(&allowed, &scope(&gateway, a, &agent).await)
                .await
                .contains("no machine")
        );
        assert_eq!(std::fs::read_dir(work.path()).unwrap().count(), 0);
    }

    // Forbidden (the Cloud): the default is no machine, and a stored "gateway" choice runs
    // nothing there: no folder is even made.
    let forbidden_settings = Settings {
        local_machine: false,
        ..open_settings()
    };
    let (cloud, tenants) = start(forbidden_settings).await;
    let a = &tenants.a;
    let agent = agent_of(&cloud, a).await;
    let work = tempfile::tempdir().unwrap();
    let denied = AgentMachines::from_settings(
        cloud.db.clone(),
        cloud.state.hub.clone(),
        &cloud.state.settings,
        work.path(),
    );
    let scope = scope(&cloud, a, &agent).await;
    assert!(open_error(&denied, &scope).await.contains("no machine"));
    choose(&cloud, a, &scope, ThreadMachine::Gateway).await;
    assert!(
        open_error(&denied, &scope)
            .await
            .contains("does not run agents on the gateway's own machine")
    );
    assert_eq!(std::fs::read_dir(work.path()).unwrap().count(), 0);
    let (status, got) = call(
        &cloud,
        "PUT",
        &format!("/v1/threads/{}/agents/{agent}/machine", scope.thread),
        &a.admin_session,
        Some(json!({ "machine": "gateway" })),
    )
    .await;
    assert_eq!(status, 400, "{got}");
    cloud.stop().await;
    gateway.stop().await;
}
