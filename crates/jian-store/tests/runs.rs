//! Runs against a real Postgres: one active run per thread and agent however many start at
//! once, a run that ended never changes, a parked run is taken back once, and another tenant
//! reaches none of it.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_core::{MessagePart, MessageParts, ThreadKind, Visibility};
use jian_store::{
    AgentId, KEPT_PER_THREAD, MAX_KEPT_RESULT_BYTES, NewAgent, NewThread, Quotas, RunOrigin,
    RunState, StoreError, ThreadId, Viewer,
};
use jian_testkit::{Side, TestDb, TwoTenants};

async fn thread_and_agent(
    test: &TestDb,
    side: &Side,
) -> (jian_store::ThreadId, jian_store::AgentId) {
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
                instructions: String::new(),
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
    (thread, agent)
}

#[tokio::test]
async fn a_thread_and_agent_have_one_active_run_whoever_starts_it_and_when() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (thread, agent) = thread_and_agent(&test, &side).await;
    let by = side.admin.account_id.clone();

    let starts = (0..8).map(|n| {
        let (db, ctx, thread, agent, by) = (&test.db, &side.ctx, &thread, &agent, &by);
        async move {
            db.start_run(ctx, thread, agent, Some(by), n, RunOrigin::Message)
                .await
                .unwrap()
        }
    });
    let results = futures_util::future::join_all(starts).await;
    assert_eq!(results.iter().filter(|(_, created)| *created).count(), 1);
    let id = &results[0].0.id;
    assert!(results.iter().all(|(run, _)| &run.id == id));

    // Ended runs are history: the next one starts fresh, and the old one never moves again.
    assert!(test.db.claim_run(&side.ctx, id).await.unwrap());
    assert!(
        test.db
            .set_run_state(&side.ctx, id, RunState::Done, None)
            .await
            .unwrap()
    );
    assert!(
        !test
            .db
            .set_run_state(&side.ctx, id, RunState::Failed, Some("late"))
            .await
            .unwrap()
    );
    let (next, created) = test
        .db
        .start_run(&side.ctx, &thread, &agent, Some(&by), 9, RunOrigin::Message)
        .await
        .unwrap();
    assert!(created && &next.id != id);
    let runs = test.db.list_runs(&side.ctx, &thread, 10).await.unwrap();
    assert_eq!(
        runs.iter().map(|r| r.state).collect::<Vec<_>>(),
        [RunState::Queued, RunState::Done]
    );

    // A run that has not started stops at once; one that has is only asked to.
    let stopped = test
        .db
        .request_run_stop(&side.ctx, &thread, &next.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(stopped.state, RunState::Stopped);
    test.stop().await;
}

#[tokio::test]
async fn a_parked_run_is_taken_back_once_and_another_tenant_sees_no_run() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (a, b) = (&tenants.a, &tenants.b);
    let (thread, agent) = thread_and_agent(&test, a).await;
    let by = a.admin.account_id.clone();
    let (run, _) = test
        .db
        .start_run(&a.ctx, &thread, &agent, Some(&by), 1, RunOrigin::Message)
        .await
        .unwrap();

    // Only a running run parks, and only on the call it names does it come back, once.
    assert!(test.db.claim_run(&a.ctx, &run.id).await.unwrap());
    assert!(
        test.db
            .pause_run(&a.ctx, &run.id, r#"{"callId":"c1"}"#)
            .await
            .unwrap()
    );
    let parked = test.db.run_by_id(&a.ctx, &run.id).await.unwrap().unwrap();
    assert_eq!(parked.state, RunState::Waiting);
    assert!(!test.db.resume_run(&a.ctx, &run.id, "c2").await.unwrap());
    assert!(test.db.resume_run(&a.ctx, &run.id, "c1").await.unwrap());
    assert!(!test.db.resume_run(&a.ctx, &run.id, "c1").await.unwrap());
    // The tenant's other runs stay out of it: B has no such run and cannot stop it.
    assert!(
        test.db
            .run(&b.ctx, &thread, &run.id)
            .await
            .unwrap()
            .is_none()
    );
    assert!(test.db.run_by_id(&b.ctx, &run.id).await.unwrap().is_none());
    assert!(
        test.db
            .request_run_stop(&b.ctx, &thread, &run.id)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        test.db
            .list_runs(&b.ctx, &thread, 10)
            .await
            .unwrap()
            .is_empty()
    );
    test.stop().await;
}

/// A run of `side` that held a machine for `ms`.
async fn run_with_machine(test: &TestDb, side: &Side, ms: u64) -> String {
    let (thread, agent) = thread_and_agent(test, side).await;
    let (run, _) = test
        .db
        .start_run(&side.ctx, &thread, &agent, None, 1, RunOrigin::Message)
        .await
        .unwrap();
    test.db
        .record_run_machine(&side.ctx, &run.id, ms)
        .await
        .unwrap();
    run.id
}

#[tokio::test]
async fn machine_minutes_sum_the_month_per_tenant_and_refuse_only_past_the_limit() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let (db, a, b) = (&test.db, &tenants.a, &tenants.b);
    let since = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    let now = i64::try_from(since.as_millis()).unwrap();
    let limit = Quotas {
        machine_minutes: Some(2),
        ..Quotas::default()
    };
    db.set_quotas(&a.ctx, &limit).await.unwrap();
    db.set_quotas(&b.ctx, &limit).await.unwrap();

    // 90 s is under 2 minutes; two runs of it are 3 minutes, over.
    run_with_machine(&test, a, 90_000).await;
    db.check_machine_quota(&a.ctx, now, None).await.unwrap();
    let second = run_with_machine(&test, a, 90_000).await;
    assert_eq!(
        db.machine_ms_this_month(&a.ctx, now, None).await.unwrap(),
        180_000
    );
    assert_eq!(
        db.quota_usage(&a.ctx, now).await.unwrap().machine_minutes,
        3
    );
    assert!(matches!(
        db.check_machine_quota(&a.ctx, now, None).await,
        Err(StoreError::QuotaExceeded(_))
    ));

    // Another month starts at zero; another tenant never saw A's time.
    db.check_machine_quota(&a.ctx, now + 40 * 86_400_000, None)
        .await
        .unwrap();
    db.check_machine_quota(&b.ctx, now, None).await.unwrap();
    assert_eq!(
        db.machine_ms_this_month(&b.ctx, now, None).await.unwrap(),
        0
    );

    // The time a run has held its machine since it last wrote counts, once, not on top of it.
    db.set_quotas(
        &a.ctx,
        &Quotas {
            machine_minutes: Some(4),
            ..Quotas::default()
        },
    )
    .await
    .unwrap();
    db.check_machine_quota(&a.ctx, now, None).await.unwrap();
    assert!(
        db.check_machine_quota(&a.ctx, now, Some((&second, 150_000)))
            .await
            .is_err()
    );
    assert_eq!(
        db.machine_ms_this_month(&a.ctx, now, Some((&second, 150_000)))
            .await
            .unwrap(),
        240_000
    );

    // No limit never refuses, however much was used.
    db.set_quotas(&a.ctx, &Quotas::default()).await.unwrap();
    db.check_machine_quota(&a.ctx, now, Some((&second, 10_000_000_000)))
        .await
        .unwrap();
    test.stop().await;
}

#[tokio::test]
async fn a_kept_result_is_read_back_whole_until_newer_ones_or_its_days_push_it_out() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (db, ctx) = (&test.db, &side.ctx);
    let (thread, _) = thread_and_agent(&test, &side).await;
    let keep = |text: String| {
        let thread = &thread;
        async move { db.keep_result(ctx, thread, "shell", &text).await.unwrap() }
    };
    let first = keep("a log with a \0 in it".to_owned()).await;
    let read = db.kept_result(ctx, &thread, first).await.unwrap();
    assert_eq!(read.as_deref(), Some("a log with a \u{fffd} in it"));

    // One too long is kept up to the limit, cut at a character, and says so.
    let long = keep("é".repeat(MAX_KEPT_RESULT_BYTES)).await;
    let read = db.kept_result(ctx, &thread, long).await.unwrap().unwrap();
    assert!(read.len() <= MAX_KEPT_RESULT_BYTES && read.ends_with("[the rest was not kept]"));

    // One of another thread is neither counted here nor pushed out from here.
    let (other, _) = thread_and_agent(&test, &side).await;
    let theirs = db.keep_result(ctx, &other, "shell", "other").await.unwrap();
    for n in 2..KEPT_PER_THREAD {
        keep(format!("log {n}")).await;
    }
    assert!(db.kept_result(ctx, &thread, first).await.unwrap().is_some());
    keep("one more".to_owned()).await;
    assert!(db.kept_result(ctx, &thread, first).await.unwrap().is_none());
    assert!(db.kept_result(ctx, &thread, long).await.unwrap().is_some());
    assert!(db.kept_result(ctx, &other, theirs).await.unwrap().is_some());

    let mut tx = db.begin(ctx).await.unwrap();
    sqlx::query("UPDATE tool_results SET created_at = now() - interval '15 days' WHERE id = $1")
        .bind(theirs)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    keep("and one".to_owned()).await;
    assert!(db.kept_result(ctx, &other, theirs).await.unwrap().is_none());
    test.stop().await;
}

/// A result in a message of the thread, by the seq and the place it is read back by.
async fn result_in(test: &TestDb, side: &Side, thread: &ThreadId, agent: &AgentId) -> i64 {
    let parts = vec![
        MessagePart::Text("It printed:".to_owned()),
        MessagePart::ToolResult {
            id: "c1".to_owned(),
            text: "in a message".to_owned(),
            is_error: false,
            ms: None,
        },
    ];
    let posted = test
        .db
        .post_agent_message(
            &side.ctx,
            thread,
            agent,
            MessageParts::new(parts).unwrap(),
            None,
        )
        .await
        .unwrap();
    posted.unwrap().message.seq
}

#[tokio::test]
async fn a_result_is_read_only_in_its_own_thread_and_by_its_own_tenant() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let mut kept = Vec::new();
    for side in [&tenants.a, &tenants.b] {
        let (thread, agent) = thread_and_agent(&test, side).await;
        let id = db.keep_result(&side.ctx, &thread, "shell", "kept").await;
        let seq = result_in(&test, side, &thread, &agent).await;
        kept.push((thread, id.unwrap(), seq));
        let (other, _) = thread_and_agent(&test, side).await;
        let (thread, id, seq) = kept.last().unwrap();
        let read = db.message_result(&side.ctx, thread, *seq, 1).await.unwrap();
        assert_eq!(read.as_deref(), Some("in a message"));
        for part in [0, 2] {
            let read = db.message_result(&side.ctx, thread, *seq, part).await;
            assert_eq!(read.unwrap(), None);
        }
        // Another thread of the same tenant, the same agent's even, has neither.
        let read = db.kept_result(&side.ctx, &other, *id).await.unwrap();
        assert_eq!(read, None);
        let read = db.message_result(&side.ctx, &other, *seq, 1).await.unwrap();
        assert_eq!(read, None);
    }
    // What a deleted message held is gone with it.
    let (thread, _, seq) = &kept[0];
    let mut tx = db.begin(&tenants.a.ctx).await.unwrap();
    sqlx::query("UPDATE messages SET deleted_at = now() WHERE thread_id = $1 AND seq = $2")
        .bind(thread.as_str())
        .bind(seq)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let read = db.message_result(&tenants.a.ctx, thread, *seq, 1).await;
    assert_eq!(read.unwrap(), None);
    for (at, (actor, victim)) in tenants.crossings().into_iter().enumerate() {
        let (thread, id, seq) = &kept[1 - at];
        assert_eq!(db.kept_result(&actor.ctx, thread, *id).await.unwrap(), None);
        let read = db.message_result(&actor.ctx, thread, *seq, 1).await;
        assert_eq!(read.unwrap(), None);
        // A thread of the other tenant takes nothing from this one.
        let wrote = db.keep_result(&actor.ctx, thread, "shell", "planted").await;
        assert!(wrote.is_err());
        let read = db.kept_result(&victim.ctx, thread, *id).await.unwrap();
        assert_eq!(read.as_deref(), Some("kept"));
    }
    test.stop().await;
}

/// What the sidebar shows: who is at work, and whose last try failed. A run that a newer one
/// followed says nothing any more, and nobody is told of a thread they do not see.
#[tokio::test]
async fn the_current_runs_are_those_still_going_and_the_last_ones_that_failed() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (side, db) = (&sides.a, &test.db);
    let viewer = |account: &jian_store::AccountId, admin| Viewer {
        account: account.clone(),
        admin,
    };
    let admin = viewer(&side.admin.account_id, true);
    let mut made = Vec::new();
    for ends in [
        &[None][..],
        &[Some(RunState::Failed)],
        &[Some(RunState::Done)],
        &[Some(RunState::Failed), Some(RunState::Done)],
        &[Some(RunState::Failed), None],
    ] {
        let (thread, agent) = thread_and_agent(&test, side).await;
        for end in ends {
            let (run, _) = db
                .start_run(&side.ctx, &thread, &agent, None, 1, RunOrigin::Message)
                .await
                .unwrap();
            if let Some(state) = end {
                db.set_run_state(&side.ctx, &run.id, *state, None)
                    .await
                    .unwrap();
            }
        }
        made.push(thread);
    }
    let current = db.current_runs(&side.ctx, &admin).await.unwrap();
    let current: Vec<_> = current.into_iter().map(|r| (r.thread, r.state)).collect();
    assert_eq!(
        current,
        [
            (made[4].clone(), RunState::Queued),
            (made[0].clone(), RunState::Queued),
            (made[1].clone(), RunState::Failed),
        ]
    );
    let peer = viewer(&side.peer.account_id, false);
    assert!(db.current_runs(&side.ctx, &peer).await.unwrap().is_empty());
    for (side, other) in [(&sides.a, &sides.b), (&sides.b, &sides.a)] {
        let outsider = viewer(&other.admin.account_id, true);
        assert!(
            db.current_runs(&side.ctx, &outsider)
                .await
                .unwrap()
                .is_empty()
        );
    }
    let of_b = viewer(&sides.b.admin.account_id, true);
    assert!(
        db.current_runs(&sides.b.ctx, &of_b)
            .await
            .unwrap()
            .is_empty()
    );
    test.stop().await;
}
