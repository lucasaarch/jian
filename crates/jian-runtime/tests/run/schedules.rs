//! The agent's say in what it does later: it keeps the schedules of who it is talking to, as they ask,
//! and nobody else's.

use jian_store::{NewSchedule, Schedule, When};

use super::*;

async fn answers(
    set: &Setup,
    run: &Run,
    calls: &[(&str, serde_json::Value)],
) -> Vec<(String, bool)> {
    let mut turns: Vec<Vec<Script>> = calls
        .iter()
        .enumerate()
        .map(|(n, (tool, input))| call(&format!("c{n}"), tool, input.clone()))
        .collect();
    turns.push(say("done"));
    let parts = Parts::new(set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, run).await, Outcome::Done);
    results(&parts)
}

async fn kept(set: &Setup) -> Vec<Schedule> {
    let page = set
        .test
        .db
        .list_schedules(&set.side.ctx, &set.agent, None, 50);
    page.await.unwrap().items
}

fn report() -> serde_json::Value {
    json!({ "name": "Report", "instruction": "Write it.", "cron": "0 9 * * 5" })
}

#[tokio::test]
async fn what_a_person_asks_for_is_kept_changed_and_dropped_for_them() {
    let set = setup().await;
    let got = answers(
        &set,
        &set.run,
        &[("save_schedule", report()), ("list_schedules", json!({}))],
    )
    .await;
    assert!(!got[0].1, "{}", got[0].0);
    let [made] = &kept(&set).await[..] else {
        panic!("one schedule");
    };
    // Theirs, and answered where they asked for it.
    assert_eq!(made.created_by, set.viewer.account);
    assert_eq!(made.thread_id.as_ref(), Some(&set.thread));
    assert_eq!(made.cron.as_deref(), Some("0 9 * * 5"));
    let listed = &got[1].0;
    for part in [made.id.as_str(), "Report", "Write it.", "0 9 * * 5", "UTC"] {
        assert!(
            got[0].0.contains(made.id.as_str()) && listed.contains(part),
            "{part}: {listed}"
        );
    }

    end_run(&set, &set.run).await;
    let run = another_run(&set, "on mondays instead").await;
    let id = made.id.as_str();
    let got = answers(
        &set,
        &run,
        &[
            ("save_schedule", json!({ "id": id, "cron": "30 8 * * 1" })),
            ("save_schedule", json!({ "id": id, "enabled": false })),
        ],
    )
    .await;
    assert!(got.iter().all(|(_, error)| !error), "{got:?}");
    let [changed] = &kept(&set).await[..] else {
        panic!("still one");
    };
    assert_eq!(changed.cron.as_deref(), Some("30 8 * * 1"));
    assert!(!changed.enabled && changed.instruction == "Write it.");

    end_run(&set, &run).await;
    let run = another_run(&set, "forget it").await;
    let drop = ("delete_schedule", json!({ "id": id }));
    let got = answers(&set, &run, &[drop.clone(), drop]).await;
    assert!(!got[0].1 && got[1].1, "{got:?}");
    assert!(kept(&set).await.is_empty());
    set.test.stop().await;
}

/// A call that is made again after a crash, or said twice, is one schedule.
#[tokio::test]
async fn the_same_schedule_asked_for_twice_is_one() {
    let set = setup().await;
    let calls = [("save_schedule", report()), ("save_schedule", report())];
    let got = answers(&set, &set.run, &calls).await;
    assert!(got.iter().all(|(_, error)| !error), "{got:?}");
    assert_eq!(kept(&set).await.len(), 1);
    set.test.stop().await;
}

#[tokio::test]
async fn a_schedule_that_cannot_be_says_why() {
    let set = setup().await;
    let with = |key: &str, value: serde_json::Value| {
        let mut input = report();
        input[key] = value;
        input
    };
    let calls: Vec<(&str, serde_json::Value)> = vec![
        ("save_schedule", json!({ "name": "x", "instruction": "y" })),
        ("save_schedule", with("at", json!("2030-01-01T09:00:00Z"))),
        ("save_schedule", with("cron", json!("* * * * *"))),
        ("save_schedule", with("cron", json!("soon"))),
        ("save_schedule", with("name", json!(" "))),
        (
            "save_schedule",
            json!({ "name": "x", "instruction": "y", "at": "2030-01-01T09:00:00" }),
        ),
        (
            "save_schedule",
            json!({ "name": "x", "instruction": "y", "at": "2020-01-01T09:00:00Z" }),
        ),
        ("save_schedule", json!({ "id": "sch_never", "name": "x" })),
    ];
    for (text, error) in answers(&set, &set.run, &calls).await {
        assert!(error && !text.is_empty(), "{text}");
    }
    assert!(kept(&set).await.is_empty());
    set.test.stop().await;
}

/// The same agent may have schedules of somebody else. They are not there for this person, under
/// whatever id they are asked for.
#[tokio::test]
async fn a_schedule_of_somebody_else_is_neither_seen_nor_touched() {
    let set = setup().await;
    let theirs = NewSchedule {
        name: "Secret".to_owned(),
        instruction: "Tell nobody.".to_owned(),
        when: When::Cron("0 7 * * *".to_owned()),
        time_zone: None,
        thread: None,
    };
    let other = &set.side.member.account_id;
    let made = set
        .test
        .db
        .create_schedule(&set.side.ctx, other, &set.agent, &theirs, 1_000)
        .await
        .unwrap();
    let id = made.id.as_str();
    let got = answers(
        &set,
        &set.run,
        &[
            ("list_schedules", json!({})),
            (
                "save_schedule",
                json!({ "id": id, "instruction": "Tell me." }),
            ),
            ("delete_schedule", json!({ "id": id })),
            ("delete_schedule", json!({ "id": "sch_never" })),
        ],
    )
    .await;
    assert!(!got[0].1 && !got[0].0.contains("Secret"), "{}", got[0].0);
    assert!(got[1].1 && got[2].1);
    // And nothing tells one that is somebody else's from one that never was.
    assert_eq!(got[2].0.replace(id, "sch_never"), got[3].0);
    assert_eq!(kept(&set).await[0].instruction, "Tell nobody.");
    set.test.stop().await;
}

/// With two people there it is nobody's to say whose it would be.
#[tokio::test]
async fn where_more_than_one_person_is_there_is_none_to_keep() {
    let set = setup().await;
    let group = NewThread {
        kind: ThreadKind::Group,
        title: None,
        members: vec![set.side.member.account_id.clone()],
        agents: vec![set.agent.clone()],
    };
    let db = &set.test.db;
    let group = db.create_thread(&set.side.ctx, &set.viewer, &group).await;
    let group = group.unwrap().unwrap().id;
    assert_eq!(
        db.only_person_in(&set.side.ctx, &group).await.unwrap(),
        None
    );
    assert_eq!(
        db.only_person_in(&set.side.ctx, &set.thread).await.unwrap(),
        Some(set.viewer.account.clone())
    );
    set.test.stop().await;
}
