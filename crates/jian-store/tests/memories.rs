//! An agent's memories against a real Postgres: versions, flash
//! expiry by an injected clock, full-text search, what a conversation may recall, links, and
//! that tenant B reads and changes nothing of tenant A's.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_core::{ThreadKind, Visibility};
use jian_store::{
    Agent, AgentId, Database, MAX_MEMORY_LINKS, MemoryQuery, MemoryWrite, NewAgent, NewThread,
    OriginKind, PersonRole, RecallScope, StoreError, Thread, ThreadId, Viewer, Who,
};
use jian_testkit::{Side, TestDb, TwoTenants};

const HOUR: i64 = 3_600_000;
const T0: i64 = 1_750_000_000_000;

fn viewer(side: &Side, admin: bool) -> Viewer {
    Viewer {
        account: if admin {
            side.admin.account_id.clone()
        } else {
            side.member.account_id.clone()
        },
        admin,
    }
}

async fn agent(db: &Database, side: &Side) -> Agent {
    db.create_agent(
        &side.ctx,
        &viewer(side, true),
        &NewAgent {
            name: "remembers".to_owned(),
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
}

async fn thread(
    db: &Database,
    side: &Side,
    by: &Viewer,
    kind: ThreadKind,
    agent: &Agent,
) -> Thread {
    let members = if kind == ThreadKind::Group {
        vec![side.member.account_id.clone()]
    } else {
        Vec::new()
    };
    db.create_thread(
        &side.ctx,
        by,
        &NewThread {
            kind,
            title: None,
            members,
            agents: vec![agent.id.clone()],
        },
    )
    .await
    .unwrap()
    .unwrap()
}

fn say(content: &str) -> MemoryWrite {
    MemoryWrite {
        content: content.to_owned(),
        ..MemoryWrite::default()
    }
}

fn everything() -> MemoryQuery {
    MemoryQuery {
        scope: RecallScope::Everything,
        search: None,
        after: None,
        limit: 100,
    }
}

async fn keys(
    db: &Database,
    side: &Side,
    agent: &AgentId,
    query: &MemoryQuery,
    now: i64,
) -> Vec<String> {
    db.list_memories(&side.ctx, agent, query, now)
        .await
        .unwrap()
        .items
        .into_iter()
        .map(|m| m.key)
        .collect()
}

#[tokio::test]
async fn a_write_with_the_wrong_version_fails_and_the_right_one_goes_through() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;

    let first = db
        .write_memory(&side.ctx, &a.id, "likes", &say("tea"), T0)
        .await
        .unwrap();
    assert_eq!(first.version, 1);
    assert_eq!(first.origin.kind, OriginKind::Manual);

    // `Some(0)` is "create only": it fails on a key that exists.
    let mut write = say("coffee");
    write.expected_version = Some(0);
    let refused = db.write_memory(&side.ctx, &a.id, "likes", &write, T0).await;
    assert!(matches!(
        refused,
        Err(StoreError::VersionConflict { current: 1 })
    ));
    write.expected_version = Some(7);
    let refused = db.write_memory(&side.ctx, &a.id, "likes", &write, T0).await;
    assert!(matches!(
        refused,
        Err(StoreError::VersionConflict { current: 1 })
    ));
    write.expected_version = Some(1);
    let second = db
        .write_memory(&side.ctx, &a.id, "likes", &write, T0)
        .await
        .unwrap();
    assert_eq!((second.version, second.content.as_str()), (2, "coffee"));
    // The refused writes changed nothing, and a stale delete is refused too.
    assert!(matches!(
        db.delete_memory(&side.ctx, &a.id, "likes", Some(1), T0)
            .await,
        Err(StoreError::VersionConflict { current: 2 })
    ));
    assert!(
        db.delete_memory(&side.ctx, &a.id, "likes", Some(2), T0)
            .await
            .unwrap()
    );
    assert!(
        db.memory(&side.ctx, &a.id, "likes", T0)
            .await
            .unwrap()
            .is_none()
    );

    for bad in ["", "Upper", "has space", &"k".repeat(101)] {
        assert!(matches!(
            db.write_memory(&side.ctx, &a.id, bad, &say("x"), T0).await,
            Err(StoreError::InvalidWorkspace(_))
        ));
    }
    test.stop().await;
}

#[tokio::test]
async fn two_writers_creating_the_same_key_at_once_cannot_both_win() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;
    let mut create = say("mine");
    create.expected_version = Some(0);
    let results = futures_util::future::join_all(
        (0..6).map(|_| db.write_memory(&side.ctx, &a.id, "race", &create, T0)),
    )
    .await;
    let won = results.iter().filter(|r| r.is_ok()).count();
    assert_eq!(won, 1, "{results:?}");
    assert!(
        results
            .iter()
            .filter_map(|r| r.as_ref().err())
            .all(|e| matches!(e, StoreError::VersionConflict { current: 1 }))
    );
    test.stop().await;
}

#[tokio::test]
async fn a_flash_memory_ends_on_the_injected_clock_and_a_permanent_one_never_turns_flash() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;

    let mut flash = say("meeting at 3");
    flash.flash_hours = Some(2);
    let written = db
        .write_memory(&side.ctx, &a.id, "now", &flash, T0)
        .await
        .unwrap();
    assert!(written.expires_at.is_some());
    assert!(
        db.memory(&side.ctx, &a.id, "now", T0 + HOUR)
            .await
            .unwrap()
            .is_some()
    );
    // Gone to every read at the expiry, before the row is purged.
    let after = T0 + 2 * HOUR;
    assert!(
        db.memory(&side.ctx, &a.id, "now", after)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        keys(db, &side, &a.id, &everything(), after)
            .await
            .is_empty()
    );
    // Writing it again is a new memory, from version 1, even asking for "create only".
    flash.expected_version = Some(0);
    let again = db
        .write_memory(&side.ctx, &a.id, "now", &flash, after)
        .await
        .unwrap();
    assert_eq!(again.version, 1);
    assert_eq!(db.purge_memories(&side.ctx, after).await.unwrap(), 0);
    assert_eq!(
        db.purge_memories(&side.ctx, after + 3 * HOUR)
            .await
            .unwrap(),
        1
    );

    // Hours outside 1..=24 are refused.
    for hours in [0, 25] {
        let mut bad = say("x");
        bad.flash_hours = Some(hours);
        assert!(matches!(
            db.write_memory(&side.ctx, &a.id, "bad", &bad, T0).await,
            Err(StoreError::InvalidWorkspace(_))
        ));
    }

    // A permanent memory written as flash stays permanent; a flash one written plain becomes it.
    db.write_memory(&side.ctx, &a.id, "keep", &say("always"), T0)
        .await
        .unwrap();
    let mut as_flash = say("still always");
    as_flash.flash_hours = Some(1);
    let kept = db
        .write_memory(&side.ctx, &a.id, "keep", &as_flash, T0)
        .await
        .unwrap();
    assert!(kept.expires_at.is_none());
    let mut brief = say("brief");
    brief.flash_hours = Some(1);
    db.write_memory(&side.ctx, &a.id, "brief", &brief, T0)
        .await
        .unwrap();
    let promoted = db
        .write_memory(&side.ctx, &a.id, "brief", &say("now permanent"), T0)
        .await
        .unwrap();
    assert!(promoted.expires_at.is_none());
    assert!(
        db.memory(&side.ctx, &a.id, "brief", T0 + 48 * HOUR)
            .await
            .unwrap()
            .is_some()
    );
    test.stop().await;
}

#[tokio::test]
async fn search_finds_by_words_best_match_first_and_pages_by_key() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;
    for (key, text) in [
        ("pet-cat", "The cat sleeps on the sofa"),
        ("pet-dog", "The dog barks"),
        ("cats-food", "cat food cat food cat"),
        ("weather", "It rains in Lisbon"),
    ] {
        db.write_memory(&side.ctx, &a.id, key, &say(text), T0)
            .await
            .unwrap();
    }
    let mut query = everything();
    query.search = Some("cat".to_owned());
    assert_eq!(
        keys(db, &side, &a.id, &query, T0).await,
        ["cats-food", "pet-cat"]
    );
    query.search = Some("lisbon".to_owned());
    assert_eq!(keys(db, &side, &a.id, &query, T0).await, ["weather"]);

    let mut paged = everything();
    paged.limit = 3;
    let page = db
        .list_memories(&side.ctx, &a.id, &paged, T0)
        .await
        .unwrap();
    assert_eq!(page.items.len(), 3);
    paged.after = page.next;
    let last = db
        .list_memories(&side.ctx, &a.id, &paged, T0)
        .await
        .unwrap();
    assert_eq!(last.items.len(), 1);
    assert!(last.next.is_none());
    test.stop().await;
}

#[tokio::test]
async fn a_direct_chat_memory_is_not_recalled_where_someone_who_was_not_there_is() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;
    let admin = viewer(&side, true);
    let member = viewer(&side, false);
    let dm_admin = thread(db, &side, &admin, ThreadKind::Dm, &a).await;
    let dm_member = thread(db, &side, &member, ThreadKind::Dm, &a).await;
    let group = thread(db, &side, &admin, ThreadKind::Group, &a).await;

    let mut secret = say("the admin is moving house");
    secret.origin = Some(dm_admin.id.clone());
    let stored = db
        .write_memory(&side.ctx, &a.id, "private", &secret, T0)
        .await
        .unwrap();
    // The origin says where it came from and who was there.
    assert_eq!(stored.origin.kind, OriginKind::Dm);
    assert_eq!(stored.origin.thread.as_ref(), Some(&dm_admin.id));
    assert!(
        stored
            .origin
            .participants
            .contains(&format!("member:{}", side.admin.account_id))
    );
    assert!(
        stored
            .origin
            .participants
            .contains(&format!("agent:{}", a.id))
    );
    let mut open = say("the office is on the second floor");
    open.origin = Some(group.id.clone());
    db.write_memory(&side.ctx, &a.id, "office", &open, T0)
        .await
        .unwrap();
    db.write_memory(&side.ctx, &a.id, "typed", &say("by a person"), T0)
        .await
        .unwrap();

    let recall = |thread: &Thread| MemoryQuery {
        scope: RecallScope::Thread(thread.id.clone()),
        ..everything()
    };
    // In the DM it was learned in, everything. In another person's DM the private one is held
    // back, and so it is in a group with the same people and one more, who was not told.
    assert_eq!(
        keys(db, &side, &a.id, &recall(&dm_admin), T0).await,
        ["office", "private", "typed"]
    );
    assert_eq!(
        keys(db, &side, &a.id, &recall(&dm_member), T0).await,
        ["office", "typed"]
    );
    assert_eq!(
        keys(db, &side, &a.id, &recall(&group), T0).await,
        ["office", "typed"]
    );
    // Without a scope everything is there, marked with its origin.
    assert_eq!(keys(db, &side, &a.id, &everything(), T0).await.len(), 3);

    // The member joins nothing new: someone who was never in the DM, in a group, is held back.
    let outsider = db
        .create_thread(
            &side.ctx,
            &member,
            &NewThread {
                kind: ThreadKind::Group,
                title: None,
                members: vec![side.peer.account_id.clone()],
                agents: vec![a.id.clone()],
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        keys(db, &side, &a.id, &recall(&outsider), T0).await,
        ["typed"]
    );
    // A search honours the scope too.
    let mut search = recall(&outsider);
    search.search = Some("moving".to_owned());
    assert!(keys(db, &side, &a.id, &search, T0).await.is_empty());
    // A thread that is not there is a refusal, not a silent empty origin.
    let mut ghost = say("x");
    ghost.origin = Some(ThreadId::new("thr_never"));
    assert!(matches!(
        db.write_memory(&side.ctx, &a.id, "ghost", &ghost, T0).await,
        Err(StoreError::InvalidWorkspace(_))
    ));
    test.stop().await;
}

/// What was said of a person in private is told to whoever asks about them only where those
/// present were there for it.
#[tokio::test]
async fn a_note_about_a_person_stays_where_those_present_heard_it() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (side, db) = (&sides.a, &test.db);
    let a = agent(db, side).await;
    let dm_admin = thread(db, side, &viewer(side, true), ThreadKind::Dm, &a).await;
    let dm_member = thread(db, side, &viewer(side, false), ThreadKind::Dm, &a).await;
    let ana = db
        .create_person(&side.ctx, &a.id, "Ana", PersonRole::Known, &[], "test")
        .await
        .unwrap();
    for (text, origin) in [("is being let go", &dm_admin), ("likes tea", &dm_member)] {
        db.add_person_note(&side.ctx, &a.id, &ana.id, text, Some(origin.id.clone()), T0)
            .await
            .unwrap()
            .unwrap();
    }
    for (asked, heard) in [(&dm_admin, "is being let go"), (&dm_member, "likes tea")] {
        let notes = db
            .person_notes(&side.ctx, &a.id, &ana.id, &asked.id, T0)
            .await
            .unwrap();
        let notes: Vec<_> = notes.into_iter().map(|note| note.content).collect();
        assert_eq!(notes, [heard]);
    }
    let crossed = db
        .person_notes(&sides.b.ctx, &a.id, &ana.id, &dm_admin.id, T0)
        .await
        .unwrap();
    assert!(crossed.is_empty());
    test.stop().await;
}

#[tokio::test]
async fn links_are_symmetric_limited_and_end_with_the_memory() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;
    for key in ["hub", "b", "a"] {
        db.write_memory(&side.ctx, &a.id, key, &say("x"), T0)
            .await
            .unwrap();
    }
    db.link_memories(&side.ctx, &a.id, "hub", "a", T0)
        .await
        .unwrap();
    db.link_memories(&side.ctx, &a.id, "b", "hub", T0)
        .await
        .unwrap();
    db.link_memories(&side.ctx, &a.id, "a", "hub", T0)
        .await
        .unwrap();
    assert_eq!(
        db.memory_links(&side.ctx, &a.id, "hub", T0).await.unwrap(),
        ["a", "b"]
    );
    assert_eq!(
        db.memory_links(&side.ctx, &a.id, "a", T0).await.unwrap(),
        ["hub"]
    );
    assert!(matches!(
        db.link_memories(&side.ctx, &a.id, "a", "missing", T0).await,
        Err(StoreError::InvalidWorkspace(_))
    ));
    assert!(
        db.unlink_memories(&side.ctx, &a.id, "b", "hub")
            .await
            .unwrap()
    );
    assert!(
        !db.unlink_memories(&side.ctx, &a.id, "b", "hub")
            .await
            .unwrap()
    );

    for n in 0..MAX_MEMORY_LINKS {
        let key = format!("n{n}");
        db.write_memory(&side.ctx, &a.id, &key, &say("x"), T0)
            .await
            .unwrap();
        let linked = db.link_memories(&side.ctx, &a.id, "hub", &key, T0).await;
        // `hub` already has `a`, so the twelfth new one is the thirteenth link.
        assert_eq!(linked.is_ok(), n + 1 < MAX_MEMORY_LINKS, "{n}");
    }
    assert_eq!(
        db.memory_links(&side.ctx, &a.id, "hub", T0)
            .await
            .unwrap()
            .len(),
        MAX_MEMORY_LINKS
    );
    db.delete_memory(&side.ctx, &a.id, "a", None, T0)
        .await
        .unwrap();
    assert!(
        !db.memory_links(&side.ctx, &a.id, "hub", T0)
            .await
            .unwrap()
            .contains(&"a".to_owned())
    );
    test.stop().await;
}

#[tokio::test]
async fn one_tenants_agent_and_memories_are_nothing_to_the_other() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    for (actor, victim) in tenants.crossings() {
        let theirs = agent(db, victim).await;
        db.write_memory(&victim.ctx, &theirs.id, "secret", &say("theirs"), T0)
            .await
            .unwrap();
        // The same agent id under the actor's context: no memory, no list, no write, no delete.
        assert!(
            db.memory(&actor.ctx, &theirs.id, "secret", T0)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            keys(db, actor, &theirs.id, &everything(), T0)
                .await
                .is_empty()
        );
        assert!(matches!(
            db.write_memory(&actor.ctx, &theirs.id, "secret", &say("mine"), T0)
                .await,
            Err(StoreError::InvalidWorkspace(_))
        ));
        assert!(
            !db.delete_memory(&actor.ctx, &theirs.id, "secret", None, T0)
                .await
                .unwrap()
        );
        assert_eq!(
            db.purge_memories(&actor.ctx, T0 + 100 * HOUR)
                .await
                .unwrap(),
            0
        );
        let kept = db
            .memory(&victim.ctx, &theirs.id, "secret", T0)
            .await
            .unwrap()
            .unwrap();
        assert_eq!((kept.content.as_str(), kept.version), ("theirs", 1));
    }
    test.stop().await;
}

async fn learned(
    db: &Database,
    side: &Side,
    agent: &AgentId,
    key: &str,
    text: &str,
    at: Option<&ThreadId>,
) {
    let mut write = say(text);
    write.origin = at.cloned();
    db.write_memory(&side.ctx, agent, key, &write, T0)
        .await
        .unwrap();
}

/// The keys found in a thread for what is said, best first.
async fn found(
    db: &Database,
    side: &Side,
    agent: &AgentId,
    at: &ThreadId,
    said: &str,
) -> Vec<String> {
    let words: Vec<String> = said.split(' ').map(str::to_owned).collect();
    db.recall_memories(&side.ctx, agent, at, &words, T0)
        .await
        .unwrap()
        .into_iter()
        .map(|found| found.memory.key)
        .collect()
}

/// Chats of an outside app, each with one person.
async fn chats<const N: usize>(
    db: &Database,
    side: &Side,
    agent: &Agent,
    people: [&str; N],
) -> [ThreadId; N] {
    let by = viewer(side, true);
    let account = db
        .create_channel_account(&side.ctx, &by, &agent.id, "whatsapp", None)
        .await
        .unwrap();
    let mut made = Vec::new();
    for person in people {
        let contact = (person, "Someone");
        let chat = db.open_channel_thread(&side.ctx, &account, person, "a chat", contact);
        made.push(chat.await.unwrap());
    }
    made.try_into().unwrap()
}

/// The whole of the rule: what is learned in each kind of place, asked for in each other.
#[tokio::test]
async fn nothing_learned_in_one_conversation_reaches_another_that_holds_anyone_else() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;
    let (admin, member) = (viewer(&side, true), viewer(&side, false));
    let dm = thread(db, &side, &admin, ThreadKind::Dm, &a).await.id;
    let dm_again = thread(db, &side, &admin, ThreadKind::Dm, &a).await.id;
    let dm_member = thread(db, &side, &member, ThreadKind::Dm, &a).await.id;
    let group = thread(db, &side, &admin, ThreadKind::Group, &a).await.id;
    let [chat_one, chat_two] = chats(db, &side, &a, ["551100000001", "551100000002"]).await;
    let places = [
        ("dm", &dm),
        ("dm_member", &dm_member),
        ("group", &group),
        ("chat_one", &chat_one),
        ("chat_two", &chat_two),
    ];
    for (place, at) in places {
        learned(db, &side, &a.id, place, "walrus", Some(at)).await;
    }
    learned(db, &side, &a.id, "typed", "walrus", None).await;
    let expected: [(&ThreadId, &[&str]); 6] = [
        (&dm, &["dm", "group", "typed"]),
        // The same two in another chat: the same people hear it.
        (&dm_again, &["dm", "group", "typed"]),
        (&dm_member, &["dm_member", "group", "typed"]),
        // The other member was in neither direct chat.
        (&group, &["group", "typed"]),
        (&chat_one, &["chat_one", "typed"]),
        (&chat_two, &["chat_two", "typed"]),
    ];
    for (at, keys) in expected {
        let mut read = found(db, &side, &a.id, at, "walrus").await;
        read.sort();
        // Six memories have the word and it is in all of them: they are few, so it is not enough
        // to leave it out, and the scope alone says what is found.
        let mut may = Vec::new();
        for key in ["dm", "dm_member", "group", "chat_one", "chat_two", "typed"] {
            let one = db.recallable_memory(&side.ctx, &a.id, at, key, T0).await;
            if one.unwrap().is_some() {
                may.push(key);
            }
        }
        assert_eq!(may, keys, "{at}");
        assert_eq!(read, keys, "{at}");
    }
    // Somebody joins the group: what was said before they came is not for them to hear.
    let peer = Who::Member(side.peer.account_id.clone());
    db.add_participant(&side.ctx, &admin, &group, &peer)
        .await
        .unwrap()
        .unwrap();
    // It is still there in the group, which heard it, and no longer in the direct chats' reach.
    assert_eq!(found(db, &side, &a.id, &group, "walrus").await.len(), 2);
    assert_eq!(found(db, &side, &a.id, &dm, "walrus").await.len(), 3);
    let dm_peer = Viewer {
        account: side.peer.account_id.clone(),
        admin: false,
    };
    let dm_peer = thread(db, &side, &dm_peer, ThreadKind::Dm, &a).await.id;
    assert_eq!(found(db, &side, &a.id, &dm_peer, "walrus").await, ["typed"]);
    test.stop().await;
}

#[tokio::test]
async fn a_memory_of_the_old_jian_comes_only_where_the_agents_maker_is_alone_with_it() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;
    learned(db, &side, &a.id, "old", "walrus", None).await;
    set(
        db,
        &side,
        "UPDATE memories SET origin_kind = 'imported' WHERE key = 'old'",
    )
    .await;
    let dm = thread(db, &side, &viewer(&side, true), ThreadKind::Dm, &a)
        .await
        .id;
    let dm_member = thread(db, &side, &viewer(&side, false), ThreadKind::Dm, &a)
        .await
        .id;
    let group = thread(db, &side, &viewer(&side, true), ThreadKind::Group, &a)
        .await
        .id;
    let [outside] = chats(db, &side, &a, ["551100000001"]).await;
    assert_eq!(found(db, &side, &a.id, &dm, "walrus").await, ["old"]);
    for at in [&dm_member, &group, &outside] {
        assert!(found(db, &side, &a.id, at, "walrus").await.is_empty());
    }
    // A memory that says nobody was there when it was learned is nobody's to hear.
    learned(db, &side, &a.id, "empty", "walrus", Some(&dm_member)).await;
    set(
        db,
        &side,
        "UPDATE memories SET origin_participants = '{}' WHERE key = 'empty'",
    )
    .await;
    assert_eq!(found(db, &side, &a.id, &dm, "walrus").await, ["old"]);
    test.stop().await;
}

async fn set(db: &Database, side: &Side, sql: &'static str) {
    let mut tx = db.begin(&side.ctx).await.unwrap();
    sqlx::query(sql).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn what_few_memories_say_is_found_and_a_word_many_have_is_not_looked_for() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;
    let dm = thread(db, &side, &viewer(&side, true), ThreadKind::Dm, &a)
        .await
        .id;
    for n in 0..20 {
        let about = format!("about project number{n} with the team");
        learned(db, &side, &a.id, &format!("note-{n}"), &about, None).await;
    }
    learned(
        db,
        &side,
        &a.id,
        "coffee",
        "likes espresso with the morning paper",
        None,
    )
    .await;
    learned(
        db,
        &side,
        &a.id,
        "machine",
        "the espresso machine, a Gaggia, descaled monthly",
        None,
    )
    .await;
    let at = &dm;
    // Every note has these words, so they say nothing of which one is wanted.
    assert!(
        found(db, &side, &a.id, at, "about project with team")
            .await
            .is_empty()
    );
    assert_eq!(
        found(db, &side, &a.id, at, "about number7").await,
        ["note-7"]
    );
    // Two words that few have are worth more than one.
    assert_eq!(
        found(db, &side, &a.id, at, "espresso gaggia about").await,
        ["machine", "coffee"]
    );
    // A key is words too, and what looks like a search is only words.
    assert_eq!(found(db, &side, &a.id, at, "machine").await, ["machine"]);
    for odd in ["'", "a&b|!c", "note:*", "(", "espresso:*"] {
        db.recall_memories(&side.ctx, &a.id, at, &[odd.to_owned()], T0)
            .await
            .unwrap();
    }
    assert!(found(db, &side, &a.id, at, "espres").await.is_empty());
    assert!(
        db.recall_memories(&side.ctx, &a.id, at, &[], T0)
            .await
            .unwrap()
            .is_empty()
    );
    // What has ended is gone.
    let mut brief = say("the parking code is tangerine");
    brief.flash_hours = Some(1);
    db.write_memory(&side.ctx, &a.id, "code", &brief, T0)
        .await
        .unwrap();
    assert_eq!(found(db, &side, &a.id, at, "tangerine").await, ["code"]);
    let code = ["tangerine".to_owned()];
    let later = db.recall_memories(&side.ctx, &a.id, at, &code, T0 + 2 * HOUR);
    assert!(later.await.unwrap().is_empty());
    test.stop().await;
}

#[tokio::test]
async fn a_linked_memory_comes_with_it_and_a_link_carries_none_where_it_may_not_go() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;
    let dm = thread(db, &side, &viewer(&side, true), ThreadKind::Dm, &a)
        .await
        .id;
    let dm_member = thread(db, &side, &viewer(&side, false), ThreadKind::Dm, &a)
        .await
        .id;
    learned(db, &side, &a.id, "boat", "the boat is a ketch", None).await;
    learned(db, &side, &a.id, "harbour", "berth forty", None).await;
    learned(db, &side, &a.id, "price", "what it cost", Some(&dm_member)).await;
    learned(db, &side, &a.id, "mooring", "two links away", None).await;
    for (one, other) in [
        ("boat", "harbour"),
        ("boat", "price"),
        ("harbour", "mooring"),
    ] {
        db.link_memories(&side.ctx, &a.id, one, other, T0)
            .await
            .unwrap();
    }
    let recalled = db
        .recall_memories(&side.ctx, &a.id, &dm, &["ketch".to_owned()], T0)
        .await
        .unwrap();
    let read: Vec<(&str, Option<&str>)> = recalled
        .iter()
        .map(|found| (found.memory.key.as_str(), found.with.as_deref()))
        .collect();
    assert_eq!(read, [("boat", None), ("harbour", Some("boat"))]);
    assert_eq!(
        found(db, &side, &a.id, &dm_member, "ketch").await,
        ["boat", "harbour", "price"]
    );
    test.stop().await;
}

#[tokio::test]
async fn no_recall_of_one_tenant_finds_a_memory_of_the_other() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let both = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let mut made = Vec::new();
    for side in [&both.a, &both.b] {
        let a = agent(db, side).await;
        let dm = thread(db, side, &viewer(side, true), ThreadKind::Dm, &a)
            .await
            .id;
        learned(
            db,
            side,
            &a.id,
            "secret",
            &format!("walrus of {}", side.id),
            None,
        )
        .await;
        made.push((a, dm));
    }
    for (at, (actor, victim)) in both.crossings().into_iter().enumerate() {
        let (mine, theirs) = (&made[at], &made[1 - at]);
        for (agent, dm) in [
            (&theirs.0, &theirs.1),
            (&theirs.0, &mine.1),
            (&mine.0, &theirs.1),
        ] {
            let words = ["walrus".to_owned()];
            let read = db
                .recall_memories(&actor.ctx, &agent.id, dm, &words, T0)
                .await;
            let read = read.unwrap();
            assert!(
                read.iter()
                    .all(|found| !found.memory.content.contains(victim.id.as_str())),
                "{read:?}"
            );
            let one = db
                .recallable_memory(&actor.ctx, &theirs.0.id, dm, "secret", T0)
                .await;
            assert_eq!(one.unwrap(), None);
        }
    }
    test.stop().await;
}
