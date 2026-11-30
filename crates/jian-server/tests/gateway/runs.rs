//! Runs through the routes: one active run per thread and agent, who may start and stop
//! one, and what another tenant or a member outside the thread reaches. No test calls a model:
//! the job that works a run is `tests/run_job.rs`.

use jian_store::{NewProviderAccount, ThreadId};
use serde_json::{Value, json};

use super::accounts::{open_settings, start};
use super::support::{Gateway, http_request};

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

async fn made(gateway: &Gateway, token: &str, path: &str, body: Value) -> Value {
    let (status, answer) = call(gateway, "POST", path, token, Some(body)).await;
    assert!(matches!(status, 200 | 201), "{path}: {status} {answer}");
    answer
}

fn id(value: &Value) -> String {
    value["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_thread_has_one_active_run_per_agent_and_only_its_members_start_and_stop_it() {
    let (gateway, tenants) = start(open_settings()).await;
    let a = &tenants.a;
    let token = a.admin_session.as_str();
    let agent = made(
        &gateway,
        token,
        "/v1/agents",
        json!({ "name": "pear", "visibility": "workspace" }),
    )
    .await;
    let thread = made(
        &gateway,
        token,
        "/v1/threads",
        json!({ "kind": "dm", "agents": [id(&agent)] }),
    )
    .await;
    let runs = format!("/v1/threads/{}/runs", id(&thread));
    let body = json!({ "agentId": id(&agent) });
    let start_run = |body: Value| call(&gateway, "POST", &runs, token, Some(body));

    // Nothing to answer yet.
    assert_eq!(start_run(body.clone()).await.0, 400);
    made(
        &gateway,
        token,
        &format!("/v1/threads/{}/messages", id(&thread)),
        json!({ "parts": [{ "type": "text", "text": "hello" }] }),
    )
    .await;

    // A second start returns the run that is active, not another.
    let (status, run) = start_run(body.clone()).await;
    assert_eq!(
        (status, run["state"].as_str()),
        (202, Some("queued")),
        "{run}"
    );
    let (status, again) = start_run(body.clone()).await;
    assert_eq!(status, 200);
    assert_eq!(id(&again), id(&run));
    // An agent that is not in the thread is refused.
    assert_eq!(start_run(json!({ "agentId": "agt_none" })).await.0, 400);
    let (_, listed) = call(&gateway, "GET", &runs, token, None).await;
    assert_eq!(listed["items"].as_array().unwrap().len(), 1);

    // A summary asked for is one job, with the agent whose model writes it, and no more than one.
    let compact = format!("/v1/threads/{}/compact", id(&thread));
    for _ in 0..2 {
        let (status, _) = call(&gateway, "POST", &compact, token, Some(body.clone())).await;
        assert_eq!(status, 202);
    }
    let stranger = json!({ "agentId": "agt_none" });
    assert_eq!(
        call(&gateway, "POST", &compact, token, Some(stranger))
            .await
            .0,
        400
    );
    let last = ThreadId::new(id(&thread));
    let last = gateway.db.last_seq(&a.ctx, &last).await.unwrap();
    let queued = jian_store::NewJob::new("thread.compact", json!({}))
        .idempotent(format!("compact:{}:{last}:asked", id(&thread)));
    let queued = gateway.db.enqueue_job(&a.ctx, queued).await.unwrap();
    assert!(!queued.created, "the route had not queued it");
    assert_eq!(queued.job.payload["agentId"], id(&agent));

    // The member who cannot see the thread, and the other tenant, meet a 404 on every route.
    let stop = format!("{runs}/{}/stop", id(&run));
    for outsider in [a.peer_session.as_str(), tenants.b.admin_session.as_str()] {
        for (method, path, body) in [
            ("GET", runs.clone(), None),
            ("POST", runs.clone(), Some(body.clone())),
            ("POST", compact.clone(), Some(body.clone())),
            ("POST", stop.clone(), None),
        ] {
            let got = call(&gateway, method, &path, outsider, body).await;
            assert_eq!(got.0, 404, "{method} {path}: {}", got.1);
        }
    }
    let (_, listed) = call(&gateway, "GET", &runs, token, None).await;
    assert_eq!(listed["items"][0]["state"], "queued");

    // Per-tool approval is gone: the route does not exist, for the owner either.
    let approval = format!("{runs}/{}/approval", id(&run));
    let got = call(
        &gateway,
        "POST",
        &approval,
        token,
        Some(json!({ "approve": true })),
    )
    .await;
    assert!(matches!(got.0, 404 | 405), "{}: {}", got.0, got.1);
    // What is going on is told to those who see the thread, and to nobody else.
    let (_, seen) = call(&gateway, "GET", "/v1/runs", token, None).await;
    assert_eq!(seen["items"][0]["id"], id(&run).as_str(), "{seen}");
    for outsider in [&a.peer_session, &tenants.b.admin_session] {
        let (_, none) = call(&gateway, "GET", "/v1/runs", outsider, None).await;
        assert_eq!(none["items"], json!([]));
    }
    // The run parks on a subagent call (as the loop does when it lets its worker go).
    let db = &gateway.db;
    assert!(db.claim_run(&a.ctx, &id(&run)).await.unwrap());
    assert!(
        db.pause_run(&a.ctx, &id(&run), r#"{"callId":"c1"}"#)
            .await
            .unwrap()
    );
    let (_, listed) = call(&gateway, "GET", &runs, token, None).await;
    assert_eq!(listed["items"][0]["state"], "waiting");

    // A run that waits on a call, like one that has not started, has no worker to stop: it
    // stops at once, and then the thread takes a new one.
    let (status, stopped) = call(&gateway, "POST", &stop, token, None).await;
    assert_eq!((status, stopped["state"].as_str()), (200, Some("stopped")));
    let (status, next) = start_run(body).await;
    assert_eq!(status, 202);
    assert_ne!(id(&next), id(&run));
    gateway.stop().await;
}

#[tokio::test]
async fn an_agents_model_is_out_of_reach_of_another_tenant() {
    let (gateway, tenants) = start(open_settings()).await;
    let (a, b) = (&tenants.a, &tenants.b);
    let token = a.admin_session.as_str();
    let agent = made(
        &gateway,
        token,
        "/v1/agents",
        json!({ "name": "pear", "visibility": "workspace" }),
    )
    .await;
    let path = format!("/v1/agents/{}/model", id(&agent));
    let account = gateway
        .db
        .create_provider_account(
            &a.ctx,
            &NewProviderAccount {
                provider: jian_core::ProviderKind::Anthropic,
                mode: jian_core::AccountMode::Api,
                label: "main".to_owned(),
                base_url: None,
                key: None,
            },
        )
        .await
        .unwrap();
    let pick = json!({ "accountId": account.id, "model": "big-1", "effort": "xhigh", "fast": true, "compactAt": 100_000 });

    // Nothing chosen: the workspace default.
    let (status, none) = call(&gateway, "GET", &path, token, None).await;
    assert_eq!(
        (status, none["model"].clone()),
        (200, Value::Null),
        "{none}"
    );
    // An account that is not the workspace's, half a choice and an empty model are refused.
    for bad in [
        json!({ "accountId": "prv_nope", "model": "big-1" }),
        json!({ "accountId": account.id, "model": null }),
        json!({ "accountId": null, "model": "big-1" }),
        json!({ "accountId": account.id, "model": "  " }),
        json!({ "accountId": account.id, "model": "big-1", "effort": "ultra" }),
        json!({ "accountId": account.id, "model": "big-1", "compactAt": 49_999 }),
    ] {
        let got = call(&gateway, "PUT", &path, token, Some(bad)).await;
        assert_eq!(got.0, 400, "{}", got.1);
    }
    let (status, set) = call(&gateway, "PUT", &path, token, Some(pick.clone())).await;
    assert_eq!((status, set), (200, pick.clone()));

    // A member who sees the agent reads it and may not change it.
    let peer = a.peer_session.as_str();
    assert_eq!(call(&gateway, "GET", &path, peer, None).await.1, pick);
    assert_eq!(
        call(
            &gateway,
            "PUT",
            &path,
            peer,
            Some(json!({ "accountId": null, "model": null }))
        )
        .await
        .0,
        403
    );
    // The other tenant finds no agent; its own agent takes none of A's accounts.
    let other = b.admin_session.as_str();
    assert_eq!(call(&gateway, "GET", &path, other, None).await.0, 404);
    assert_eq!(
        call(&gateway, "PUT", &path, other, Some(pick.clone()))
            .await
            .0,
        404
    );
    let theirs = made(
        &gateway,
        other,
        "/v1/agents",
        json!({ "name": "plum", "visibility": "workspace" }),
    )
    .await;
    let theirs_path = format!("/v1/agents/{}/model", id(&theirs));
    assert_eq!(
        call(&gateway, "PUT", &theirs_path, other, Some(pick.clone()))
            .await
            .0,
        400
    );
    assert_eq!(call(&gateway, "GET", &path, token, None).await.1, pick);

    // Another account of the same vendor becomes the active one: the agent keeps its model and
    // answers through that account. One of another vendor changes nothing.
    let account_of = async |provider, mode| {
        let made = gateway
            .db
            .create_provider_account(
                &a.ctx,
                &NewProviderAccount {
                    provider,
                    mode,
                    label: "another".to_owned(),
                    base_url: None,
                    key: None,
                },
            )
            .await
            .unwrap();
        let active = gateway.db.activate_provider_account(&a.ctx, &made.id).await;
        active.unwrap().unwrap().id
    };
    account_of(jian_core::ProviderKind::Groq, jian_core::AccountMode::Api).await;
    assert_eq!(call(&gateway, "GET", &path, token, None).await.1, pick);
    let plan = account_of(
        jian_core::ProviderKind::Anthropic,
        jian_core::AccountMode::Subscription,
    )
    .await;
    assert_eq!(
        call(&gateway, "GET", &path, token, None).await.1,
        json!({ "accountId": plan, "model": "big-1", "effort": "xhigh", "fast": true, "compactAt": 100_000 })
    );

    // Both null takes the choice back.
    let clear = json!({ "accountId": null, "model": null, "effort": null, "fast": false, "compactAt": null });
    let (status, cleared) = call(&gateway, "PUT", &path, token, Some(clear.clone())).await;
    assert_eq!((status, cleared), (200, clear));
    gateway.stop().await;
}

#[tokio::test]
async fn an_objective_is_seen_by_its_thread_and_set_only_by_its_members() {
    let (gateway, tenants) = start(open_settings()).await;
    let a = &tenants.a;
    let token = a.admin_session.as_str();
    let agent = made(
        &gateway,
        token,
        "/v1/agents",
        json!({ "name": "pear", "visibility": "workspace" }),
    )
    .await;
    let thread = made(
        &gateway,
        token,
        "/v1/threads",
        json!({ "kind": "dm", "agents": [id(&agent)] }),
    )
    .await;
    let path = format!(
        "/v1/threads/{}/agents/{}/objective",
        id(&thread),
        id(&agent)
    );
    let set = json!({ "text": "ship the report" });

    // None yet; an empty one and an agent that is not in the thread are refused.
    assert_eq!(call(&gateway, "GET", &path, token, None).await.0, 404);
    let empty = json!({ "text": "  " });
    assert_eq!(
        call(&gateway, "PUT", &path, token, Some(empty)).await.0,
        400
    );
    let stray = format!("/v1/threads/{}/agents/agt_none/objective", id(&thread));
    let got = call(&gateway, "PUT", &stray, token, Some(set.clone())).await;
    assert_eq!(got.0, 400);

    // Setting it opens it and queues the run that works on it.
    let (status, objective) = call(&gateway, "PUT", &path, token, Some(set.clone())).await;
    assert_eq!(status, 200, "{objective}");
    assert_eq!(objective["state"], "open");
    assert_eq!(objective["text"], "ship the report");
    let (_, runs) = call(
        &gateway,
        "GET",
        &format!("/v1/threads/{}/runs", id(&thread)),
        token,
        None,
    )
    .await;
    assert_eq!(runs["items"].as_array().unwrap().len(), 1);
    assert_eq!(runs["items"][0]["state"], "queued");
    let (status, read) = call(&gateway, "GET", &path, token, None).await;
    assert_eq!(
        (status, read["text"].as_str()),
        (200, Some("ship the report"))
    );

    // The member outside the thread and the other tenant meet a 404 on every route.
    for outsider in [a.peer_session.as_str(), tenants.b.admin_session.as_str()] {
        for method in ["GET", "PUT", "DELETE"] {
            let body = (method == "PUT").then(|| set.clone());
            let got = call(&gateway, method, &path, outsider, body).await;
            assert_eq!(got.0, 404, "{method}: {}", got.1);
        }
    }
    let (_, read) = call(&gateway, "GET", &path, token, None).await;
    assert_eq!(read["state"], "open");

    // Dropping it works once.
    let (status, dropped) = call(&gateway, "DELETE", &path, token, None).await;
    assert_eq!(
        (status, dropped["state"].as_str()),
        (200, Some("cancelled"))
    );
    assert_eq!(call(&gateway, "DELETE", &path, token, None).await.0, 409);
    gateway.stop().await;
}

#[tokio::test]
async fn a_threads_subagents_are_seen_by_it_and_stopped_only_by_its_members() {
    let (gateway, tenants) = start(open_settings()).await;
    let a = &tenants.a;
    let token = a.admin_session.as_str();
    let agent = made(
        &gateway,
        token,
        "/v1/agents",
        json!({ "name": "pear", "visibility": "workspace" }),
    )
    .await;
    let mut threads = Vec::new();
    for _ in 0..2 {
        let thread = made(
            &gateway,
            token,
            "/v1/threads",
            json!({ "kind": "dm", "agents": [id(&agent)] }),
        )
        .await;
        made(
            &gateway,
            token,
            &format!("/v1/threads/{}/messages", id(&thread)),
            json!({ "parts": [{ "type": "text", "text": "hello" }] }),
        )
        .await;
        threads.push(id(&thread));
    }
    let (parent, other) = (&threads[0], &threads[1]);
    let runs = format!("/v1/threads/{parent}/runs");
    let (status, run) = call(
        &gateway,
        "POST",
        &runs,
        token,
        Some(json!({ "agentId": id(&agent) })),
    )
    .await;
    assert_eq!(status, 202, "{run}");
    let spawned = gateway
        .db
        .spawn_subagent(
            &a.ctx,
            &jian_store::NewSubagent {
                parent_thread: &jian_store::ThreadId::new(parent.as_str()),
                parent_run: &id(&run),
                parent_call: "c1",
                agent: &jian_store::AgentId::new(id(&agent)),
                brief: "look into it",
                wait: false,
                tier: jian_store::SubagentTier::Deep,
            },
            jian_store::SubagentLimits {
                max_depth: 2,
                max_running: 4,
            },
        )
        .await
        .unwrap();
    let jian_store::Spawn::Made(sub) = spawned else {
        panic!("not made: {spawned:?}");
    };
    let list = format!("/v1/threads/{parent}/subagents");
    let stop = format!("/v1/threads/{parent}/subagents/{}/stop", sub.child_thread);

    // The thread lists it; another thread of the same member does not.
    let (status, listed) = call(&gateway, "GET", &list, token, None).await;
    assert_eq!(status, 200, "{listed}");
    assert_eq!(listed["items"].as_array().unwrap().len(), 1);
    assert_eq!(listed["items"][0]["state"], "running");
    assert_eq!(listed["items"][0]["brief"], "look into it");
    let other_list = format!("/v1/threads/{other}/subagents");
    let (_, none) = call(&gateway, "GET", &other_list, token, None).await;
    assert!(none["items"].as_array().unwrap().is_empty());

    // The member outside the thread and the other tenant meet a 404; so does a subagent that is
    // not this thread's.
    for outsider in [a.peer_session.as_str(), tenants.b.admin_session.as_str()] {
        assert_eq!(call(&gateway, "GET", &list, outsider, None).await.0, 404);
        assert_eq!(call(&gateway, "POST", &stop, outsider, None).await.0, 404);
    }
    let wrong = format!("/v1/threads/{other}/subagents/{}/stop", sub.child_thread);
    assert_eq!(call(&gateway, "POST", &wrong, token, None).await.0, 404);
    let (_, still) = call(&gateway, "GET", &list, token, None).await;
    assert_eq!(still["items"][0]["state"], "running");

    // A member stops it; nobody holds its run, so the route tells the thread it is stopped.
    let (status, stopped) = call(&gateway, "POST", &stop, token, None).await;
    assert_eq!(status, 200, "{stopped}");
    assert_eq!(stopped["state"], "stopped");
    assert_eq!(stopped["report"], "the subagent was stopped");
    let messages = format!("/v1/threads/{parent}/messages");
    let (_, messages) = call(&gateway, "GET", &messages, token, None).await;
    assert!(messages.to_string().contains("was stopped"), "{messages}");
    assert_eq!(call(&gateway, "POST", &stop, token, None).await.0, 409);
    gateway.stop().await;
}
