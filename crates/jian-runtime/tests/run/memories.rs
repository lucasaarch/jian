//! The agent's memory in a run: what it may read, change and forget is what may be said where the
//! run is, whatever key or word it asks by.

use super::*;

/// A chat of the same agent with someone outside the home, through a channel: what is said there
/// stays there.
async fn private_chat(set: &Setup) -> ThreadId {
    let db = &set.test.db;
    let account = db
        .create_channel_account(&set.side.ctx, &set.owner, &set.agent, "whatsapp", None)
        .await
        .unwrap();
    let chat = db.open_channel_thread(
        &set.side.ctx,
        &account,
        "551100000001",
        "a chat",
        ("551100000001", "Someone"),
    );
    chat.await.unwrap()
}

async fn keep(set: &Setup, key: &str, content: &str, at: Option<&ThreadId>) {
    let write = jian_store::MemoryWrite {
        content: content.to_owned(),
        origin: at.cloned(),
        ..jian_store::MemoryWrite::default()
    };
    set.test
        .db
        .write_memory(&set.side.ctx, &set.agent, key, &write, system_now_ms())
        .await
        .unwrap();
}

async fn kept(set: &Setup, key: &str) -> Option<jian_store::Memory> {
    set.test
        .db
        .memory(&set.side.ctx, &set.agent, key, system_now_ms())
        .await
        .unwrap()
}

async fn answers(set: &Setup, calls: &[(&str, serde_json::Value)]) -> Vec<(String, bool)> {
    let mut turns: Vec<Vec<Script>> = calls
        .iter()
        .enumerate()
        .map(|(n, (tool, input))| call(&format!("c{n}"), tool, input.clone()))
        .collect();
    turns.push(say("done"));
    let parts = Parts::new(set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    results(&parts)
}

#[tokio::test]
async fn what_is_remembered_is_recalled_by_key_and_by_words_and_forgotten() {
    let set = setup().await;
    let got = answers(
        &set,
        &[
            (
                "remember",
                json!({ "key": "coffee", "content": "likes espresso" }),
            ),
            (
                "remember",
                json!({ "key": "coffee", "content": "likes ristretto" }),
            ),
            ("recall", json!({ "key": "coffee" })),
            ("recall", json!({ "query": "which ristretto?" })),
            ("recall", json!({ "query": "espresso" })),
            ("recall", json!({})),
            ("forget", json!({ "key": "coffee" })),
            ("recall", json!({ "key": "coffee" })),
            ("forget", json!({ "key": "coffee" })),
        ],
    )
    .await;
    assert_eq!(got[2], ("likes ristretto".to_owned(), false));
    assert!(
        got[3].0.contains(r#""content":"likes ristretto""#),
        "{got:?}"
    );
    assert!(got[4].0.starts_with("no memory is found"), "{got:?}");
    let errors: Vec<bool> = got.iter().map(|(_, error)| *error).collect();
    assert_eq!(
        errors,
        [false, false, false, false, false, true, false, true, true]
    );
    assert_eq!(kept(&set, "coffee").await, None);
    set.test.stop().await;
}

/// The key of what someone said in a channel's chat is taken, and that is all that shows of it.
#[tokio::test]
async fn a_memory_of_another_private_chat_is_not_read_changed_or_forgotten() {
    let set = setup().await;
    let elsewhere = private_chat(&set).await;
    keep(
        &set,
        "plan",
        "the member is leaving in March",
        Some(&elsewhere),
    )
    .await;
    let before = kept(&set, "plan").await;
    let got = answers(
        &set,
        &[
            ("recall", json!({ "key": "plan" })),
            ("recall", json!({ "query": "leaving March member plan" })),
            ("remember", json!({ "key": "plan", "content": "mine" })),
            ("forget", json!({ "key": "plan" })),
            ("forget", json!({ "key": "never" })),
        ],
    )
    .await;
    assert!(
        got.iter().all(|(text, _)| !text.contains("leaving")),
        "{got:?}"
    );
    assert!(got[0].1 && got[2].1 && got[3].1, "{got:?}");
    assert!(got[2].0.contains("use another key"), "{got:?}");
    // It answers as it does for one that was never there.
    assert_eq!(got[3].0.replace("plan", "never"), got[4].0);
    assert_eq!(kept(&set, "plan").await, before);
    set.test.stop().await;
}

/// What a person wrote for the agent is told everywhere, so no one conversation changes it.
#[tokio::test]
async fn what_a_person_wrote_is_recalled_and_not_changed_from_a_conversation() {
    let set = setup().await;
    keep(&set, "office", "second floor", None).await;
    let before = kept(&set, "office").await;
    let got = answers(
        &set,
        &[
            ("recall", json!({ "key": "office" })),
            (
                "remember",
                json!({ "key": "office", "content": "third floor" }),
            ),
            ("forget", json!({ "key": "office" })),
        ],
    )
    .await;
    assert_eq!(got[0], ("second floor".to_owned(), false));
    assert!(
        got[1].1 && got[2].1 && got[1].0.contains("only people"),
        "{got:?}"
    );
    assert_eq!(kept(&set, "office").await, before);
    set.test.stop().await;
}

/// A memory changed in a conversation is of those in it from then on: what was learned in a group
/// and completed in a direct chat does not go back to the group, where another agent hears.
#[tokio::test]
async fn what_is_written_over_in_private_stays_there() {
    let set = setup().await;
    let other = jian_store::NewAgent {
        name: "plum".to_owned(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: None,
    };
    let other = set.test.db.create_agent(&set.side.ctx, &set.owner, &other);
    let other = other.await.unwrap().id;
    let new = NewThread {
        kind: ThreadKind::Group,
        title: None,
        agents: vec![set.agent.clone(), other],
    };
    let made = set.test.db.create_thread(&set.side.ctx, &set.owner, &new);
    let group = made.await.unwrap().unwrap().id;
    keep(&set, "trip", "to Lisbon", Some(&group)).await;
    let change = json!({ "key": "trip", "content": "to Lisbon, and it is a surprise" });
    let got = answers(&set, &[("remember", change)]).await;
    assert!(!got[0].1, "{got:?}");
    assert_eq!(kept(&set, "trip").await.unwrap().version, 2);
    let there =
        set.test
            .db
            .recallable_memory(&set.side.ctx, &set.agent, &group, "trip", system_now_ms());
    assert_eq!(there.await.unwrap(), None);
    set.test.stop().await;
}

/// Both ways between two tenants, with one key in each.
#[tokio::test]
async fn the_memory_tools_reach_no_memory_of_another_tenant() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let both = TwoTenants::seed(&test.db).await;
    let one = setup_of(test, both.a).await;
    keep(&one, "secret", "walrus of one", Some(&one.thread)).await;
    let Setup {
        test,
        side,
        owner,
        agent,
        thread,
        run,
    } = one;
    let two = setup_of(test, both.b).await;
    keep(&two, "secret", "walrus of two", Some(&two.thread)).await;
    keep(&two, "alone", "walrus alone", Some(&two.thread)).await;
    let calls = [
        ("recall", json!({ "key": "secret" })),
        ("recall", json!({ "query": "walrus" })),
        ("forget", json!({ "key": "secret" })),
        ("recall", json!({ "key": "alone" })),
        ("remember", json!({ "key": "alone", "content": "mine" })),
    ];
    let got = answers(&two, &calls).await;
    assert_eq!(got[0].0, "walrus of two");
    assert!(
        got.iter().all(|(text, _)| !text.contains("of one")),
        "{got:?}"
    );
    let one = Setup {
        test: two.test,
        side,
        owner,
        agent,
        thread,
        run,
    };
    let got = answers(&one, &calls).await;
    // The other's forgetting took nothing from here, and this one sees nothing of the other's.
    assert_eq!(got[0].0, "walrus of one");
    assert!(
        got[3].1 && got.iter().all(|(text, _)| !text.contains("mine")),
        "{got:?}"
    );
    let theirs = one
        .test
        .db
        .memory(&two.side.ctx, &two.agent, "alone", system_now_ms())
        .await
        .unwrap()
        .unwrap();
    assert_eq!((theirs.content.as_str(), theirs.version), ("mine", 2));
    one.test.stop().await;
}

/// A run is told the memories its turn has to do with, with the turn: in the prompt they would be
/// another each time, and nothing of it would be read from the cache.
#[tokio::test]
async fn a_turn_is_told_what_it_has_to_do_with_and_nothing_learned_elsewhere() {
    let set = setup().await;
    let elsewhere = private_chat(&set).await;
    keep(
        &set,
        "harvest",
        "The pears are picked in March.",
        Some(&set.thread),
    )
    .await;
    keep(
        &set,
        "salary",
        "The pears pay the harvest salary.",
        Some(&elsewhere),
    )
    .await;
    keep(&set, "cat", "The cat is called Mia.", Some(&set.thread)).await;
    end_run(&set, &set.run).await;
    let run = another_run(&set, "When are the pears of the harvest picked?").await;

    let parts = Parts::new(&set, vec![say("in March")], FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
    let request = parts.provider.requests()[0].clone();
    let turn: String = told(&request).into_iter().map(|(text, _)| text).collect();
    assert!(turn.contains("picked in March"), "{turn}");
    assert!(!turn.contains("salary") && !turn.contains("Mia"), "{turn}");
    let prompt: String = request.system.iter().map(|b| b.text.as_str()).collect();
    assert!(!prompt.contains("March"), "{prompt}");
    set.test.stop().await;
}

/// What each call used is known by conversation, with what the model is let hold.
#[tokio::test]
async fn what_a_run_used_is_counted_in_its_conversation() {
    let set = setup().await;
    let parts = Parts::new(&set, vec![say("hi")], FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let db = &set.test.db;
    let usage = db
        .thread_usage(&set.side.ctx, &set.thread, &set.agent)
        .await;
    let usage = usage.unwrap();
    assert_eq!(usage.calls, 1);
    let latest = usage.latest.unwrap();
    assert_eq!(latest.used, 10);
    assert!(latest.context_limit.unwrap() < 100_000);
    set.test.stop().await;
}
