//! `use_tools` in a run: its calls go through what every call goes through, what they return stays
//! out of the conversation, and offering it costs the cache nothing.

use std::sync::atomic::Ordering;

use super::fakes::{Does, World, parts, results, with};
use super::*;

fn plan(id: &str, input: serde_json::Value) -> Vec<Script> {
    call(id, "use_tools", input)
}

#[tokio::test]
async fn what_a_plan_reads_reaches_neither_the_next_request_nor_the_thread() {
    let set = setup().await;
    let world = World::new();
    let tools = with(&world, &[("bulk", Does::Large)]);
    let turns = vec![
        plan(
            "c1",
            json!({ "steps": [{ "as": "b", "call": "bulk" }], "output": "b.length" }),
        ),
        // A later plan of the run has it still, and calls nothing.
        plan(
            "c2",
            json!({ "steps": [], "output": "b.slice(0, 1)[0].length" }),
        ),
        say("done"),
    ];
    let parts = parts(&set, tools, turns);
    assert_eq!(parts.run(&parts.slot()).await, Outcome::Done);
    let requests = parts.provider.requests();
    assert_eq!(
        results(&requests[2]),
        [
            ("c1".to_owned(), "40000".to_owned(), false),
            ("c2".to_owned(), "11".to_owned(), false)
        ]
    );
    assert_eq!(world.calls.lock().unwrap().len(), 1);
    for request in &requests {
        assert!(!format!("{:?}", request.messages).contains("SECRET-BULK"));
    }
    let thread = format!("{:?}", thread_parts(&set).await);
    assert!(!thread.contains("SECRET-BULK") && thread.len() < 4_000);
    set.test.stop().await;
}

#[tokio::test]
async fn every_call_of_a_plan_has_an_id_of_its_own_and_is_counted() {
    let set = setup().await;
    let world = World::new();
    let tools = with(&world, &[("look", Does::Read), ("change", Does::Write)]);
    let steps = json!([
        { "as": "r", "call": "look", "each": "[1, 2]", "input": { "n": "${item}" } },
        { "as": "w", "call": "change" }
    ]);
    let turns = vec![
        plan("c1", json!({ "steps": steps, "output": "[r, w]" })),
        say("done"),
    ];
    let parts = parts(&set, tools, turns);
    assert_eq!(parts.run(&parts.slot()).await, Outcome::Done);
    assert_eq!(
        *world.calls.lock().unwrap(),
        ["c1.0 {\"n\":1}", "c1.1 {\"n\":2}", "c1.2 {}"]
    );
    let given = results(&parts.provider.requests()[1]);
    assert_eq!(given[0].1, "[[\"old\",\"old\"],\"new\"]");
    set.test.stop().await;
}

#[tokio::test]
async fn the_third_refusal_inside_plans_ends_the_run() {
    let set = setup().await;
    let world = World::new();
    let tools = with(&world, &[("change", Does::Write)]);
    let refused = |id| {
        plan(
            id,
            json!({ "steps": [{ "call": "change", "input": { "query": "drop table users" } }] }),
        )
    };
    let turns = vec![refused("c1"), refused("c2"), refused("c3"), say("on")];
    let parts = parts(&set, tools, turns);
    let Outcome::Failed(why) = parts.run(&parts.slot()).await else {
        panic!("it went on");
    };
    assert!(why.contains("refused 3"), "{why}");
    let requests = parts.provider.requests();
    assert_eq!(requests.len(), 3);
    let given = results(&requests[1]);
    assert!(given[0].2 && given[0].1.contains("guard rail"), "{given:?}");
    assert!(world.calls.lock().unwrap().is_empty());
    set.test.stop().await;
}

#[tokio::test]
async fn a_plan_calls_no_tool_that_is_not_for_plans() {
    let set = setup().await;
    let world = World::new();
    let tools = with(&world, &[("look", Does::Read)]);
    let mut turns: Vec<_> = [
        "shell",
        "read_file",
        "spawn_subagent",
        "remember",
        "use_tools",
    ]
    .into_iter()
    .map(|name| {
        plan(
            name,
            json!({ "steps": [{ "call": name, "input": { "command": "ls" } }] }),
        )
    })
    .collect();
    turns.push(plan("near", json!({ "steps": [{ "call": "look_value" }] })));
    turns.push(say("done"));
    let parts = parts(&set, tools, turns);
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let requests = parts.provider.requests();
    let given = results(requests.last().unwrap());
    assert!(
        given
            .iter()
            .all(|(_, text, failed)| *failed && text.contains("Nothing was called"))
    );
    assert!(
        given.last().unwrap().1.contains("Near it:\nlook("),
        "{given:?}"
    );
    assert_eq!(parts.executor.opened(), 0);
    assert!(world.calls.lock().unwrap().is_empty());
    set.test.stop().await;
}

#[tokio::test]
async fn a_stop_drops_what_a_plan_had_in_flight() {
    let set = setup().await;
    let world = World::new();
    let tools = with(&world, &[("look", Does::Hang)]);
    let steps = json!([{ "call": "look", "each": "[1, 2, 3]" }]);
    let parts = parts(&set, tools, vec![plan("c1", json!({ "steps": steps }))]);
    let slot = parts.slot();
    {
        let mut run = std::pin::pin!(parts.run(&slot));
        while world.now.load(Ordering::SeqCst) < 3 {
            tokio::select! {
                _ = &mut run => panic!("it ended"),
                () = tokio::time::sleep(Duration::from_millis(5)) => {}
            }
        }
    }
    assert_eq!(world.now.load(Ordering::SeqCst), 0);
    set.test.stop().await;
}

#[tokio::test]
async fn a_plan_starts_from_a_result_kept_in_its_thread_and_from_no_other() {
    let set = setup().await;
    let (db, ctx) = (&set.test.db, &set.side.ctx);
    let kept = json!({ "rows": (0..5_000).collect::<Vec<_>>() }).to_string();
    let own = db
        .keep_result(ctx, &set.thread, "look", &kept)
        .await
        .unwrap();
    let elsewhere = db
        .create_thread(
            ctx,
            &set.viewer,
            &NewThread {
                kind: ThreadKind::Dm,
                title: None,
                members: Vec::new(),
                agents: vec![set.agent.clone()],
            },
        )
        .await
        .unwrap()
        .unwrap()
        .id;
    let other = db
        .keep_result(ctx, &elsewhere, "look", &kept)
        .await
        .unwrap();
    let from = |id: i64| json!({ "steps": [{ "as": "k", "result": id.to_string() }], "output": "k.rows.at(-1)" });
    let world = World::new();
    let tools = with(&world, &[("look", Does::Read)]);
    let turns = vec![plan("c1", from(own)), plan("c2", from(other)), say("done")];
    let parts = parts(&set, tools, turns);
    assert_eq!(parts.run(&parts.slot()).await, Outcome::Done);
    let given = results(&parts.provider.requests()[2]);
    assert_eq!(given[0].1, "4999");
    assert!(given[1].2 && given[1].1.contains("no result"), "{given:?}");
    set.test.stop().await;
}

#[tokio::test]
async fn a_tool_that_waits_to_be_loaded_is_called_by_a_plan_without_loading_it() {
    let set = setup().await;
    let seen = super::on_demand::Calls::default();
    let mut parts = Parts::new(
        &set,
        vec![
            plan(
                "c1",
                json!({ "steps": [{ "call": "ops__acme__paint_hull", "input": { "note": "x" } }] }),
            ),
            say("done"),
        ],
        FakeMachineScript::default(),
    );
    parts.tools = super::on_demand::connected(&seen);
    assert_eq!(parts.run(&parts.slot()).await, Outcome::Done);
    let requests = parts.provider.requests();
    assert!(
        requests[0]
            .params
            .on_demand
            .deferred
            .contains(&"ops__acme__paint_hull".to_owned())
    );
    assert_eq!(seen.lock().unwrap().len(), 1);
    assert!(requests[1].params.on_demand.loads.is_empty());
    set.test.stop().await;
}

/// The tool opens every request, so it must be the same bytes on each; and a run that has nothing
/// for a plan to call is not told of it.
#[tokio::test]
async fn what_a_turn_caches_is_how_the_next_begins_when_plans_are_offered() {
    let set = setup().await;
    let world = World::new();
    let mut requests = Vec::new();
    let mut run = set.run.clone();
    for words in ["and then?", "and after that?", ""] {
        let tools = with(&world, &[("look", Does::Read)]);
        let steps = json!([{ "as": "l", "call": "look" }]);
        let turns = vec![
            plan("c1", json!({ "steps": steps, "output": "l" })),
            say("an answer"),
        ];
        let parts = parts(&set, tools, turns);
        assert_eq!(parts.run_from(&parts.slot(), &run).await, Outcome::Done);
        requests.push(parts.provider.requests()[0].clone());
        end_run(&set, &run).await;
        if !words.is_empty() {
            run = another_run(&set, words).await;
        }
    }
    assert!(
        requests[0]
            .tools
            .iter()
            .any(|tool| tool.name == "use_tools")
    );
    for pair in requests.windows(2) {
        assert_eq!(pair[0].tools, pair[1].tools);
        assert_eq!(pair[0].system, pair[1].system);
    }
    let (second, third) = (told(&requests[1]), told(&requests[2]));
    let mark = second.iter().position(|(_, marked)| *marked).unwrap();
    let words = |told: &[(String, bool)]| told.iter().map(|t| t.0.clone()).collect::<Vec<_>>();
    assert_eq!(words(&third[..=mark]), words(&second[..=mark]));

    end_run(&set, &run).await;
    let last = another_run(&set, "and without?").await;
    let parts = Parts::new(&set, vec![say("none")], FakeMachineScript::default());
    assert_eq!(parts.run_from(&parts.slot(), &last).await, Outcome::Done);
    let none = &parts.provider.requests()[0];
    assert!(none.tools.iter().all(|tool| tool.name != "use_tools"));
    set.test.stop().await;
}
