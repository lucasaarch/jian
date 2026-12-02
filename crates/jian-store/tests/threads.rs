//! Agents, threads and messages against a real Postgres: a home sees all of its own, another
//! tenant sees nothing, message numbers have no hole under concurrent writers, and the import of
//! the old conversations can run twice.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use jian_core::{MessageParts, ThreadKind};
use jian_store::{
    Agent, AgentId, AgentPatch, Author, Database, ImportOutcome, LegacyAgent, LegacyChat,
    LegacyMessage, LegacyThread, MessageId, NewAgent, NewMessage, NewThread, StoreError, Thread,
    Window,
};
use jian_testkit::{Side, TestDb, TwoTenants};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");

fn new_agent(name: &str) -> NewAgent {
    NewAgent {
        name: name.to_owned(),
        description: String::new(),
        role: None,
        instructions: "be brief".to_owned(),
        avatar: None,
    }
}

fn dm(agent: &Agent) -> NewThread {
    NewThread {
        kind: ThreadKind::Dm,
        title: None,
        agents: vec![agent.id.clone()],
    }
}

fn text(text: &str, key: Option<&str>) -> NewMessage {
    NewMessage {
        parts: MessageParts::text(text).unwrap(),
        reply_to: None,
        client_key: key.map(str::to_owned),
    }
}

async fn make_agent(db: &Database, side: &Side, name: &str) -> Agent {
    db.create_agent(&side.ctx, &new_agent(name)).await.unwrap()
}

#[tokio::test]
async fn a_home_lists_every_agent_and_thread_and_an_archived_agent_takes_no_new_one() {
    let test = TestDb::start(SCRATCH).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (db, ctx) = (&test.db, &side.ctx);
    let first = make_agent(db, &side, "First").await;
    let second = db.create_agent(ctx, &new_agent("Second")).await.unwrap();
    let listed = db.list_agents(ctx, None, 50).await.unwrap().items;
    assert_eq!(
        listed.iter().map(|a| &a.id).collect::<Vec<_>>(),
        [&first.id, &second.id]
    );

    let mine = db.create_thread(ctx, &dm(&first)).await.unwrap().unwrap();
    // Several direct chats with one agent are allowed.
    let again = db.create_thread(ctx, &dm(&first)).await.unwrap().unwrap();
    assert_ne!(mine.id, again.id);
    let group = NewThread {
        kind: ThreadKind::Group,
        title: Some("team".to_owned()),
        agents: vec![first.id.clone(), second.id.clone()],
    };
    let group = db.create_thread(ctx, &group).await.unwrap().unwrap();
    assert_eq!(group.agents, [first.id.clone(), second.id.clone()]);
    assert_eq!(
        db.list_threads(ctx, None, None, 50)
            .await
            .unwrap()
            .items
            .len(),
        3
    );
    let of_second = db
        .list_agent_threads(ctx, &second.id, None, 50)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        of_second.items.iter().map(|t| &t.id).collect::<Vec<_>>(),
        [&group.id]
    );

    let rename = AgentPatch {
        name: Some("Renamed".to_owned()),
        ..AgentPatch::default()
    };
    let done = db
        .update_agent(ctx, &second.id, &rename)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(done.name, "Renamed");
    db.archive_agent(ctx, &second.id).await.unwrap().unwrap();
    assert_eq!(db.list_agents(ctx, None, 50).await.unwrap().items.len(), 1);
    // An archived agent is not offered for a new thread.
    assert!(db.create_thread(ctx, &dm(&second)).await.unwrap().is_none());
}

#[tokio::test]
async fn another_tenant_sees_nothing_of_an_agent_a_thread_or_a_message() {
    let test = TestDb::start(SCRATCH).await;
    let sides = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let (a, b) = (&sides.a, &sides.b);
    let agent = make_agent(db, a, "Mine").await;
    let thread = db
        .create_thread(&a.ctx, &dm(&agent))
        .await
        .unwrap()
        .unwrap();
    let posted = db
        .post_message(&a.ctx, &thread.id, text("a", None))
        .await
        .unwrap()
        .unwrap();

    // B's people, with A's ids and B's context.
    {
        assert!(db.agent(&b.ctx, &agent.id).await.unwrap().is_none());
        assert!(
            db.list_agents(&b.ctx, None, 50)
                .await
                .unwrap()
                .items
                .is_empty()
        );
        assert!(db.thread(&b.ctx, &thread.id).await.unwrap().is_none());
        assert!(
            db.list_threads(&b.ctx, None, None, 50)
                .await
                .unwrap()
                .items
                .is_empty()
        );
        assert!(
            db.list_messages(&b.ctx, &thread.id, Window::Latest, 10)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            db.post_message(&b.ctx, &thread.id, text("b", None))
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            db.delete_message(&b.ctx, &thread.id, &posted.message.id)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            db.create_thread(&b.ctx, &dm(&agent))
                .await
                .unwrap()
                .is_none()
        );
    }
}

#[tokio::test]
async fn writers_at_once_get_numbers_from_one_to_n_and_a_key_makes_one_message() {
    let test = TestDb::start(SCRATCH).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (db, ctx) = (&test.db, &side.ctx);
    let agent = make_agent(db, &side, "Busy").await;
    let group = NewThread {
        kind: ThreadKind::Group,
        title: None,
        agents: vec![agent.id.clone()],
    };
    let thread = db.create_thread(ctx, &group).await.unwrap().unwrap();

    let writer = |tag: &'static str| {
        let (db, ctx, id) = (db, ctx, thread.id.clone());
        async move {
            for n in 0..20 {
                db.post_message(ctx, &id, text(&format!("{tag} {n}"), None))
                    .await
                    .unwrap()
                    .unwrap();
            }
        }
    };
    tokio::join!(writer("x"), writer("y"));
    let page = db
        .list_messages(ctx, &thread.id, Window::Latest, 100)
        .await
        .unwrap()
        .unwrap();
    let seqs: Vec<i64> = page.items.iter().map(|m| m.seq).collect();
    assert_eq!(seqs, (1..=40).collect::<Vec<_>>());

    // The same key, twice and at once, as the same author: one message.
    let (one, two) = tokio::join!(
        db.post_message(ctx, &thread.id, text("once", Some("k1"))),
        db.post_message(ctx, &thread.id, text("once", Some("k1"))),
    );
    let (one, two) = (one.unwrap().unwrap(), two.unwrap().unwrap());
    assert_eq!(one.message.id, two.message.id);
    assert_eq!([one.created, two.created].iter().filter(|c| **c).count(), 1);
    // Another key is another message.
    let other = db
        .post_message(ctx, &thread.id, text("once", Some("k2")))
        .await
        .unwrap()
        .unwrap();
    assert!(other.created);
    assert_eq!(other.message.seq, 42);

    // Cursors read both ways with no overlap.
    let newest = db
        .list_messages(ctx, &thread.id, Window::Latest, 10)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(newest.items.first().unwrap().seq, 33);
    let older = db
        .list_messages(ctx, &thread.id, Window::Before(newest.next.unwrap()), 10)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(older.items.last().unwrap().seq, 32);
    let newer = db
        .list_messages(ctx, &thread.id, Window::After(40), 10)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        newer.items.iter().map(|m| m.seq).collect::<Vec<_>>(),
        [41, 42]
    );
    assert!(newer.next.is_none());
}

#[tokio::test]
async fn a_person_edits_or_deletes_their_words_and_a_deleted_message_keeps_its_place() {
    let test = TestDb::start(SCRATCH).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (db, ctx) = (&test.db, &side.ctx);
    let agent = make_agent(db, &side, "Pal").await;
    let group = NewThread {
        kind: ThreadKind::Group,
        title: None,
        agents: vec![agent.id.clone()],
    };
    let thread = db.create_thread(ctx, &group).await.unwrap().unwrap();
    let first = db
        .post_message(ctx, &thread.id, text("one", None))
        .await
        .unwrap()
        .unwrap()
        .message;
    let reply = NewMessage {
        reply_to: Some(first.id.clone()),
        ..text("two", None)
    };
    let second = db
        .post_message(ctx, &thread.id, reply)
        .await
        .unwrap()
        .unwrap()
        .message;
    assert_eq!(second.reply_to.as_ref(), Some(&first.id));
    let stray = NewMessage {
        reply_to: Some(MessageId::new("msg_nowhere")),
        ..text("three", None)
    };
    assert!(db.post_message(ctx, &thread.id, stray).await.is_err());

    let parts = MessageParts::text("edited").unwrap();
    let edited = db
        .edit_message(ctx, &thread.id, &first.id, &parts)
        .await
        .unwrap()
        .unwrap();
    assert!(edited.edited_at.is_some());
    let gone = db
        .delete_message(ctx, &thread.id, &first.id)
        .await
        .unwrap()
        .unwrap();
    assert!(gone.deleted && gone.parts.is_empty() && gone.seq == 1);
    assert!(
        db.delete_message(ctx, &thread.id, &first.id)
            .await
            .unwrap()
            .is_none()
    );
    let page = db
        .list_messages(ctx, &thread.id, Window::Latest, 10)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(page.items.len(), 2);

    // An agent writes through the store only, and only from inside the thread.
    let said = MessageParts::text("hello").unwrap();
    let posted = db
        .post_agent_message(
            ctx,
            &thread.id,
            &agent.id,
            said.clone(),
            Some("run-1".to_owned()),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(posted.message.author, Author::Agent(agent.id.clone()));
    // What an agent said is not a person's to change.
    let denied = db
        .edit_message(ctx, &thread.id, &posted.message.id, &parts)
        .await
        .unwrap_err();
    assert!(matches!(denied, StoreError::Denied(_)));
    let stranger = AgentId::new("agt_stranger");
    assert!(
        db.post_agent_message(ctx, &thread.id, &stranger, said, None)
            .await
            .unwrap()
            .is_none()
    );

    // Tool parts and unmapped (legacy) content survive a write and a read, in order.
    let parts = vec![
        jian_core::MessagePart::ToolCall {
            id: "c1".into(),
            name: "shell".into(),
            input: r#"{"command":"ls"}"#.into(),
        },
        jian_core::MessagePart::ToolResult {
            id: "c1".into(),
            text: "a\nb".into(),
            is_error: true,
            ms: Some(1_240),
        },
        jian_core::MessagePart::Legacy {
            kind: "reaction".into(),
            json: r#"{"emoji":"x"}"#.into(),
        },
    ];
    let tools = db
        .post_agent_message(
            ctx,
            &thread.id,
            &agent.id,
            MessageParts::new(parts.clone()).unwrap(),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(tools.message.parts, parts);
    let page = db
        .list_messages(ctx, &thread.id, Window::Latest, 1)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(page.items[0].parts, parts);
}

fn legacy_message(id: &str, role: &str, content: &str, at: &str) -> LegacyMessage {
    LegacyMessage {
        id: id.to_owned(),
        role: role.to_owned(),
        content: content.to_owned(),
        created_at: at.to_owned(),
        author_id: None,
        author_name: None,
        extras: None,
    }
}

#[tokio::test]
async fn imported_conversations_keep_their_order_and_a_second_run_adds_nothing() {
    let test = TestDb::start(SCRATCH).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (db, a, b) = (&test.db, &sides.a, &sides.b);
    let agent = LegacyAgent {
        id: "p-1".to_owned(),
        name: "Old agent".to_owned(),
        instructions: "x".to_owned(),
        summary: "what it did".to_owned(),
        avatar: None,
        created_at: "2026-01-01 10:00:00+00".to_owned(),
    };
    let desk = LegacyThread {
        id: "s-1".to_owned(),
        agent_id: "p-1".to_owned(),
        title: Some("desk".to_owned()),
        created_at: "2026-01-02 10:00:00+00".to_owned(),
        chat: None,
    };
    let chat = LegacyThread {
        id: "s-2".to_owned(),
        chat: Some(LegacyChat {
            channel: "whatsapp".to_owned(),
            chat_id: "5511999990000".to_owned(),
            title: Some("Ana".to_owned()),
        }),
        ..desk.clone()
    };
    let mut from_ana = legacy_message("m-3", "user", "oi", "2026-01-02 11:00:00+00");
    from_ana.author_id = Some("5511999990000".to_owned());
    from_ana.author_name = Some("Ana".to_owned());
    from_ana.extras = Some("{\"reactions\":[\"+1\"]}".to_owned());
    let desk_messages = [
        legacy_message("m-1", "user", "first", "2026-01-02 10:01:00+00"),
        legacy_message("m-2", "assistant", "second", "2026-01-02 10:02:00+00"),
    ];
    for round in 0..2 {
        let expected = if round == 0 {
            ImportOutcome::Imported
        } else {
            ImportOutcome::AlreadyThere
        };
        assert_eq!(db.import_agent(&a.ctx, &agent).await.unwrap(), expected);
        assert_eq!(db.import_thread(&a.ctx, &desk).await.unwrap(), expected);
        assert_eq!(db.import_thread(&a.ctx, &chat).await.unwrap(), expected);
        let done = db
            .import_messages(&a.ctx, "s-1", &desk_messages)
            .await
            .unwrap();
        assert!(done.iter().all(|o| *o.as_ref().unwrap() == expected));
        db.import_messages(&a.ctx, "s-2", std::slice::from_ref(&from_ana))
            .await
            .unwrap();
    }
    let threads: Vec<Thread> = db.list_threads(&a.ctx, None, None, 50).await.unwrap().items;
    assert_eq!(threads.len(), 2, "no duplicates after the second run");
    let dm = threads.iter().find(|t| t.kind == ThreadKind::Dm).unwrap();
    let page = db
        .list_messages(&a.ctx, &dm.id, Window::Latest, 10)
        .await
        .unwrap()
        .unwrap();
    let said: Vec<(i64, &str)> = page
        .items
        .iter()
        .map(|m| (m.seq, m.author.kind()))
        .collect();
    assert_eq!(said, [(1, "member"), (2, "agent")]);
    let channel = threads
        .iter()
        .find(|t| t.kind == ThreadKind::Channel)
        .unwrap();
    assert!(channel.origin.is_some());
    let page = db
        .list_messages(&a.ctx, &channel.id, Window::Latest, 10)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(
        page.items[0].parts.len(),
        2,
        "the reactions are kept as a legacy part"
    );

    // The other tenant has none of it.
    assert!(
        db.list_threads(&b.ctx, None, None, 50)
            .await
            .unwrap()
            .items
            .is_empty()
    );
}

#[tokio::test]
async fn a_message_someone_outside_wrote_is_neither_edited_nor_deleted_here() {
    let test = TestDb::start(SCRATCH).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (db, ctx) = (&test.db, &side.ctx);
    let agent = make_agent(db, &side, "Pal").await;
    let thread = db.create_thread(ctx, &dm(&agent)).await.unwrap().unwrap();
    let said = MessageParts::text("hi from outside").unwrap();
    let theirs = db
        .post_external_message(ctx, &thread.id, ("whatsapp:+15550100", "Ana"), said, None)
        .await
        .unwrap()
        .unwrap()
        .message;
    assert!(matches!(theirs.author, Author::External { .. }));

    let parts = MessageParts::text("words put in their mouth").unwrap();
    let edited = db.edit_message(ctx, &thread.id, &theirs.id, &parts).await;
    assert!(matches!(edited, Err(StoreError::Denied(_))), "{edited:?}");
    let deleted = db.delete_message(ctx, &thread.id, &theirs.id).await;
    assert!(matches!(deleted, Err(StoreError::Denied(_))), "{deleted:?}");
    let page = db
        .list_messages(ctx, &thread.id, Window::Latest, 10)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(page.items.len(), 1);
    assert!(!page.items[0].deleted && page.items[0].edited_at.is_none());
    assert_eq!(page.items[0].parts, theirs.parts);
}
