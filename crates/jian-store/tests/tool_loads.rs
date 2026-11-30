//! The tools an agent keeps loaded in a thread, against a real Postgres: their order, what a
//! summary lets go of, that two agents of a thread do not share them, and that tenant A reads and
//! changes nothing of tenant B's.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_core::{MessageParts, ThreadKind, Visibility};
use jian_store::{AgentId, Database, NewAgent, NewThread, ThreadId, Viewer};
use jian_testkit::{Side, TestDb, TwoTenants};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");

/// A thread of the side's admin with the agents `names`, and one message in it per `seq`.
async fn thread(db: &Database, side: &Side, names: &[&str]) -> (ThreadId, Vec<AgentId>) {
    let by = Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    };
    let mut agents = Vec::new();
    for name in names {
        let new = NewAgent {
            name: (*name).to_owned(),
            description: String::new(),
            role: None,
            instructions: String::new(),
            avatar: None,
            visibility: Visibility::Workspace,
            viewers: Vec::new(),
        };
        agents.push(db.create_agent(&side.ctx, &by, &new).await.unwrap().id);
    }
    let new = NewThread {
        kind: if agents.len() > 1 {
            ThreadKind::Group
        } else {
            ThreadKind::Dm
        },
        title: None,
        members: Vec::new(),
        agents: agents.clone(),
    };
    let thread = db
        .create_thread(&side.ctx, &by, &new)
        .await
        .unwrap()
        .unwrap();
    for _ in 0..30 {
        let said = MessageParts::text("hi").unwrap();
        db.post_agent_message(&side.ctx, &thread.id, &agents[0], said, None)
            .await
            .unwrap()
            .unwrap();
    }
    (thread.id, agents)
}

async fn loads(
    db: &Database,
    side: &Side,
    thread: &ThreadId,
    agent: &AgentId,
) -> Vec<(String, i64)> {
    let all = db.tool_loads(&side.ctx, thread, agent).await.unwrap();
    all.into_iter().map(|load| (load.name, load.seq)).collect()
}

fn named(all: &[(&str, i64)]) -> Vec<(String, i64)> {
    all.iter().map(|(n, seq)| ((*n).to_owned(), *seq)).collect()
}

#[tokio::test]
async fn loads_come_back_in_the_order_they_were_made_and_one_made_again_keeps_its_place() {
    let test = TestDb::start(SCRATCH).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let (thread, agents) = thread(db, &side, &["One"]).await;
    let me = &agents[0];
    let add = async |seq, names: &[&str]| {
        db.add_tool_loads(&side.ctx, &thread, me, seq, names)
            .await
            .unwrap();
    };
    add(5, &["zeta", "alpha"]).await;
    // Two calls of one message.
    add(5, &["beta"]).await;
    add(2, &["early"]).await;
    add(9, &["alpha", "late"]).await;
    add(9, &[]).await;
    assert_eq!(
        loads(db, &side, &thread, me).await,
        named(&[
            ("early", 2),
            ("zeta", 5),
            ("alpha", 5),
            ("beta", 5),
            ("late", 9)
        ])
    );
    test.stop().await;
}

#[tokio::test]
async fn a_load_not_used_between_two_summaries_is_over_and_can_be_made_again() {
    let test = TestDb::start(SCRATCH).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (db, ctx) = (&test.db, &side.ctx);
    let (thread, agents) = thread(db, &side, &["One"]).await;
    let me = &agents[0];
    db.add_tool_loads(ctx, &thread, me, 3, &["idle", "used"])
        .await
        .unwrap();
    db.save_checkpoint(ctx, &thread, 10, "first").await.unwrap();
    // One summary lets go of nothing: what was loaded before it may be what it was about.
    assert_eq!(
        loads(db, &side, &thread, me).await,
        named(&[("idle", 3), ("used", 3)])
    );
    db.use_tool_load(ctx, &thread, me, "used", 12)
        .await
        .unwrap();
    // An older use, arriving late, does not undo a newer one.
    db.use_tool_load(ctx, &thread, me, "used", 4).await.unwrap();
    // A tool that was never loaded is not by being used.
    db.use_tool_load(ctx, &thread, me, "stray", 12)
        .await
        .unwrap();
    db.save_checkpoint(ctx, &thread, 20, "second")
        .await
        .unwrap();
    assert_eq!(loads(db, &side, &thread, me).await, named(&[("used", 3)]));
    db.add_tool_loads(ctx, &thread, me, 25, &["idle", "used"])
        .await
        .unwrap();
    assert_eq!(
        loads(db, &side, &thread, me).await,
        named(&[("used", 3), ("idle", 25)])
    );
    test.stop().await;
}

#[tokio::test]
async fn two_agents_of_a_thread_do_not_share_their_loads() {
    let test = TestDb::start(SCRATCH).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (db, ctx) = (&test.db, &side.ctx);
    let (shared, agents) = thread(db, &side, &["One", "Two"]).await;
    let (_, outsider) = thread(db, &side, &["Three"]).await;
    db.add_tool_loads(ctx, &shared, &agents[0], 3, &["mine"])
        .await
        .unwrap();
    db.add_tool_loads(ctx, &shared, &agents[1], 4, &["theirs"])
        .await
        .unwrap();
    // Not in the thread: nothing is written for it.
    db.add_tool_loads(ctx, &shared, &outsider[0], 5, &["none"])
        .await
        .unwrap();
    db.use_tool_load(ctx, &shared, &agents[1], "mine", 9)
        .await
        .unwrap();
    assert_eq!(
        loads(db, &side, &shared, &agents[0]).await,
        named(&[("mine", 3)])
    );
    assert_eq!(
        loads(db, &side, &shared, &agents[1]).await,
        named(&[("theirs", 4)])
    );
    assert!(loads(db, &side, &shared, &outsider[0]).await.is_empty());
    test.stop().await;
}

#[tokio::test]
async fn a_tenant_reads_and_changes_nothing_of_another_tenants_loads() {
    let test = TestDb::start(SCRATCH).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let a = thread(db, &tenants.a, &["One"]).await;
    let b = thread(db, &tenants.b, &["One"]).await;
    for (side, (thread, agents)) in [(&tenants.a, &a), (&tenants.b, &b)] {
        let ctx = &side.ctx;
        db.add_tool_loads(ctx, thread, &agents[0], 3, &["kept", "idle"])
            .await
            .unwrap();
        db.save_checkpoint(ctx, thread, 5, "first").await.unwrap();
        db.use_tool_load(ctx, thread, &agents[0], "kept", 8)
            .await
            .unwrap();
    }
    for ((actor, victim), (thread, agents)) in tenants.crossings().into_iter().zip([&b, &a]) {
        let agent = &agents[0];
        let before = loads(db, victim, thread, agent).await;
        assert_eq!(before, named(&[("kept", 3), ("idle", 3)]));

        assert!(loads(db, actor, thread, agent).await.is_empty());
        db.add_tool_loads(&actor.ctx, thread, agent, 9, &["planted", "idle"])
            .await
            .unwrap();
        db.use_tool_load(&actor.ctx, thread, agent, "idle", 9)
            .await
            .unwrap();
        // The victim's tool the actor "used" is as idle as it was: its next summary ends it.
        assert!(loads(db, actor, thread, agent).await.is_empty());
        assert_eq!(loads(db, victim, thread, agent).await, before);
        assert!(
            !db.save_checkpoint(&actor.ctx, thread, 20, "forged")
                .await
                .unwrap()
        );
        assert_eq!(loads(db, victim, thread, agent).await, before);
        db.save_checkpoint(&victim.ctx, thread, 20, "second")
            .await
            .unwrap();
        assert_eq!(
            loads(db, victim, thread, agent).await,
            named(&[("kept", 3)])
        );

        // The role itself cannot read the other's table.
        let schema = victim.schema();
        for sql in [
            format!("SELECT * FROM {schema}.tool_loads"),
            format!("UPDATE {schema}.tool_loads SET used_seq = 99"),
            format!("DELETE FROM {schema}.tool_loads"),
        ] {
            let code = jian_testkit::sql_error_code(db, &actor.ctx, None, &sql).await;
            assert_eq!(code.as_deref(), Some("42501"), "{} -> {sql}", actor.id);
        }
    }
    test.stop().await;
}

#[tokio::test]
async fn deleting_the_thread_takes_its_loads() {
    let test = TestDb::start(SCRATCH).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (db, ctx) = (&test.db, &side.ctx);
    let (thread, agents) = thread(db, &side, &["One"]).await;
    db.add_tool_loads(ctx, &thread, &agents[0], 3, &["t"])
        .await
        .unwrap();
    let mut tx = db.begin(ctx).await.unwrap();
    let count = "SELECT count(*) FROM tool_loads";
    let held: i64 = sqlx::query_scalar(count).fetch_one(&mut *tx).await.unwrap();
    assert_eq!(held, 1);
    for sql in [
        "DELETE FROM messages",
        "DELETE FROM thread_participants",
        "DELETE FROM threads",
    ] {
        sqlx::query(sql).execute(&mut *tx).await.unwrap();
    }
    let held: i64 = sqlx::query_scalar(count).fetch_one(&mut *tx).await.unwrap();
    assert_eq!(held, 0);
    drop(tx);
    test.stop().await;
}
