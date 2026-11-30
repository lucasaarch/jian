//! What people wrote in a thread, as it is kept beside a summary, against a real Postgres: whose
//! words they are, how much of them, and that tenant A reads nothing of tenant B's.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_core::{MessageParts, ThreadKind, Visibility};
use jian_store::{AgentId, Database, NewAgent, NewMessage, NewThread, ThreadId, Viewer};
use jian_testkit::{Side, TestDb, TwoTenants};

fn admin(side: &Side) -> Viewer {
    Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    }
}

async fn chat(db: &Database, side: &Side) -> (ThreadId, AgentId) {
    let new = NewAgent {
        name: "pear".to_owned(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: None,
        visibility: Visibility::Workspace,
        viewers: Vec::new(),
    };
    let agent = db
        .create_agent(&side.ctx, &admin(side), &new)
        .await
        .unwrap()
        .id;
    let new = NewThread {
        kind: ThreadKind::Dm,
        title: None,
        members: Vec::new(),
        agents: vec![agent.clone()],
    };
    let thread = db.create_thread(&side.ctx, &admin(side), &new).await;
    (thread.unwrap().unwrap().id, agent)
}

async fn say(db: &Database, side: &Side, thread: &ThreadId, text: &str) -> jian_store::Message {
    let new = NewMessage {
        parts: MessageParts::text(text).unwrap(),
        reply_to: None,
        client_key: None,
    };
    let posted = db.post_message(&side.ctx, &admin(side), thread, new).await;
    posted.unwrap().unwrap().message
}

async fn words(
    db: &Database,
    side: &Side,
    thread: &ThreadId,
    before: i64,
    room: usize,
) -> Vec<String> {
    let said = db
        .people_words(&side.ctx, thread, before, room)
        .await
        .unwrap();
    said.into_iter().map(|said| said.text).collect()
}

#[tokio::test]
async fn only_what_people_wrote_before_a_point_and_have_not_taken_back() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let (thread, agent) = chat(db, &side).await;
    say(db, &side, &thread, "first").await;
    let regretted = say(db, &side, &thread, "regretted").await;
    let answer = MessageParts::text("an answer").unwrap();
    db.post_agent_message(&side.ctx, &thread, &agent, answer, None)
        .await
        .unwrap();
    say(db, &side, &thread, "second").await;
    let last = say(db, &side, &thread, "now").await;
    db.delete_message(&side.ctx, &admin(&side), &thread, &regretted.id)
        .await
        .unwrap();
    assert_eq!(
        words(db, &side, &thread, last.seq, 10_000).await,
        ["first", "second"]
    );
    test.stop().await;
}

#[tokio::test]
async fn the_newest_that_fit_and_a_pasted_one_crowds_out_no_other() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let (thread, _) = chat(db, &side).await;
    for text in ["old", &"é".repeat(5_000), "recent"] {
        say(db, &side, &thread, text).await;
    }
    let kept = words(db, &side, &thread, i64::MAX, 1_000).await;
    assert_eq!(kept.len(), 3);
    assert!(kept[1].len() <= 125 && kept[1].ends_with("(the rest was left out)"));
    assert!(kept.iter().map(String::len).sum::<usize>() <= 1_000);
    // The newest stay when not all fit.
    for n in 0..20 {
        say(db, &side, &thread, &format!("note {n:02} of the day")).await;
    }
    let kept = words(db, &side, &thread, i64::MAX, 160).await;
    assert_eq!(kept.last().unwrap(), "note 19 of the day");
    assert!(kept.len() < 20 && kept.iter().all(|text| text.starts_with("note")));
    assert!(words(db, &side, &thread, i64::MAX, 0).await.is_empty());
    test.stop().await;
}

#[tokio::test]
async fn another_tenants_words_are_out_of_reach() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    for (victim, actor) in [(&sides.a, &sides.b), (&sides.b, &sides.a)] {
        let (thread, _) = chat(&test.db, victim).await;
        say(&test.db, victim, &thread, "a secret").await;
        assert_eq!(
            words(&test.db, victim, &thread, i64::MAX, 1_000).await,
            ["a secret"]
        );
        assert!(
            words(&test.db, actor, &thread, i64::MAX, 1_000)
                .await
                .is_empty()
        );
    }
    test.stop().await;
}
