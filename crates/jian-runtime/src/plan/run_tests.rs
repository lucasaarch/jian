//! What a plan calls, in what order, and what comes back of it.

use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::{Value, json};

use super::fakes::{ROOM, World, json_of, office, plan};
use super::kept::Kept;
use super::run::{Limits, run_plan};

/// The example the tool's own description gives, which models will copy.
#[tokio::test]
async fn the_example_of_the_description_does_what_it_says() {
    let spec = crate::plan_tools::use_tools_spec();
    let example = spec.description.split("Example, ").nth(1).unwrap();
    let example = &example[example.find('{').unwrap()..];
    let world = World::default()
        .tool("hr__members", true, |_| {
            Ok(json!([{"id": 1, "name": "Ana", "level": "senior"}, {"id": 2, "name": "Bo", "level": "junior"}]).to_string())
        })
        .tool("hr__budget", true, |i| Ok(json!({"level": i["level"], "limit": 20}).to_string()))
        .tool("fin__expenses", true, |i| {
            assert!(i["user"].is_i64(), "a whole `${{}}` keeps its type: {i}");
            assert!(i["title"].as_str().unwrap().starts_with("Q3 "), "{i}");
            Ok(json!([{"amount": 15 * i["user"].as_i64().unwrap()}]).to_string())
        });
    let text = plan(&world, json_of(example)).await.unwrap();
    assert_eq!(json_of(&text), json!([{"name": "Bo", "over": 10}]));
    assert_eq!(world.calls(), 5, "each level is asked for once");
}

#[tokio::test]
async fn results_go_from_step_to_step_and_only_the_output_comes_back() {
    let world = office();
    let text = plan(
        &world,
        json!({"steps": [
        {"as": "team", "call": "members"},
        {"as": "spent", "call": "expenses", "each": "team", "input": {"user": "${item.id}"}}
    ], "output": "team.map((m, i) => `${m.name}: ${spent[i].length}`).join(', ')"}),
    )
    .await
    .unwrap();
    assert_eq!(text, "Ana: 1, Bo: 2, Cy: 3");
}

#[tokio::test]
async fn an_input_is_filled_where_it_says_and_kept_as_it_is_elsewhere() {
    let world = office().tool("echo", false, |input| Ok(input.to_string()));
    let text = plan(&world, json!({"steps": [
        {"as": "team", "call": "members"},
        {"as": "e", "call": "echo", "input": {
            "id": "${team[1].id}", "text": "to ${team[0].name} ($5, $${x})", "all": "${team.map(m => m.id)}",
            "deep": [{"k": "${`${team.length}!`}"}], "plain": "$HOME {a}", "n": 1
        }}
    ], "output": "e"}))
    .await
    .unwrap();
    assert_eq!(
        json_of(&text),
        json!({
            "id": 2, "text": "to Ana ($5, ${x})", "all": [1, 2, 3], "deep": [{"k": "3!"}], "plain": "$HOME {a}", "n": 1
        })
    );
}

#[tokio::test]
async fn each_and_output_are_taken_however_they_are_written() {
    let world = office();
    for (each, output) in [
        (json!("[1, 3]"), json!("r.map(x => x.id)")),
        (json!("${[1, 3]}"), json!("${r.map(x => x.id)}")),
        (json!([1, 3]), json!(["${r[0].id}", "${r[1].id}"])),
    ] {
        let text = plan(
            &world,
            json!({"steps": [
            {"as": "r", "call": "pick", "each": each, "input": {"id": "${item}"}}
        ], "output": output}),
        )
        .await
        .unwrap();
        assert_eq!(json_of(&text), json!([1, 3]));
    }
    let text = plan(
        &world,
        json!({"steps": [{"as": "t", "call": "text"}],
        "output": "Errors: ${t.split('\n').filter(l => /ERROR/.test(l)).length}"}),
    )
    .await
    .unwrap();
    assert_eq!(text, "Errors: 1");
}

#[tokio::test]
async fn without_an_output_a_small_result_is_shown_and_a_large_one_is_described() {
    let world = office().tool("large", true, |_| {
        Ok(json!({"items": vec![json!({"id": 1, "body": "b".repeat(500)}); 300]}).to_string())
    });
    let text = plan(&world, json!({"steps": [{"as": "m", "call": "pick", "input": {"id": 1}}, {"as": "l", "call": "large"}]}))
        .await
        .unwrap();
    assert!(text.contains("m: {\"id\":1}"), "{text}");
    assert!(
        text.contains("l (kept, not shown): {items: [300 of {body: text of 500 bytes"),
        "{text}"
    );
    assert!(text.len() < 400, "{text}");
}

#[tokio::test]
async fn what_one_plan_kept_the_next_reads_without_a_call() {
    let world = office();
    let kept = Mutex::new(Kept::default());
    let limits = Limits::default();
    let first = json!({"steps": [{"as": "team", "call": "members"}], "output": "team.length"});
    assert_eq!(
        run_plan(&first, &world, &kept, ROOM, &limits)
            .await
            .unwrap(),
        "3"
    );
    let next = json!({"steps": [], "output": "team[2].name"});
    assert_eq!(
        run_plan(&next, &world, &kept, ROOM, &limits).await.unwrap(),
        "Cy"
    );
    assert_eq!(world.calls(), 1);
    // Another run's results are in another `Kept`: there is nothing to reach them by.
    let other = Mutex::new(Kept::default());
    let error = run_plan(&next, &world, &other, ROOM, &limits)
        .await
        .unwrap_err();
    assert!(
        error.contains("there is no `team`; nothing is kept yet"),
        "{error}"
    );
}

#[tokio::test]
async fn a_mistake_anywhere_is_found_before_anything_is_called() {
    let world = office().needing("pick", &["id"]);
    let ok = json!({"as": "a", "call": "send", "input": {"to": "x"}});
    for (second, output, saying) in [
        (
            json!({"call": "pick", "input": {"id": "${a.}"}}),
            json!(null),
            "step `s2`, `input`",
        ),
        (
            json!({"call": "pick", "input": {}}),
            json!(null),
            "`input` has no `id`. Call it as pick(id: number)",
        ),
        (
            json!({"call": "nothing"}),
            json!(null),
            "near: list(q: string)",
        ),
        (json!({"call": "shell"}), json!(null), "called directly"),
        (
            json!({"call": "use_tools"}),
            json!(null),
            "there is no tool",
        ),
        (
            json!({"call": "pick", "input": {"id": "${b.id}"}}),
            json!(null),
            "there is no `b`; known here: a",
        ),
        (
            json!({"call": "pick", "input": {"id": "${item}"}}),
            json!(null),
            "`item` is only there",
        ),
        (
            json!({"as": "b", "call": "pick", "input": {"id": "${b.id}"}}),
            json!(null),
            "there is no `b`",
        ),
        (
            json!({"as": "a", "call": "text"}),
            json!(null),
            "two steps are called `a`",
        ),
        (
            json!({"as": "Math", "call": "text"}),
            json!(null),
            "none of the language's own",
        ),
        (
            json!({"as": "a b", "call": "text"}),
            json!(null),
            "letters, digits",
        ),
        (
            json!({"call": "text", "each": "a.map("}),
            json!(null),
            "`each`",
        ),
        (
            json!({"call": "text", "input": [1]}),
            json!(null),
            "`input` is an object",
        ),
        (json!({}), json!(null), "`call` is required"),
        (json!({"call": "text"}), json!("a.filter(x => "), "`output`"),
        (
            json!({"call": "text"}),
            json!("send({to: 1})"),
            "called by a step",
        ),
        (
            json!({"call": "text"}),
            json!("missing.length"),
            "there is no `missing`; known here: a, s2",
        ),
    ] {
        let error = plan(&world, json!({"steps": [ok, second], "output": output}))
            .await
            .unwrap_err();
        assert!(error.contains(saying), "{second}: {error}");
        assert!(error.ends_with("Nothing was called."), "{error}");
    }
    let many: Vec<Value> = (0..21).map(|_| json!({"call": "text"})).collect();
    assert!(plan(&world, json!({"steps": many})).await.is_err());
    for nonsense in [
        json!(null),
        json!({}),
        json!({"steps": "x"}),
        json!({"steps": [1]}),
        json!([]),
    ] {
        assert!(plan(&world, nonsense).await.is_err());
    }
    assert_eq!(world.calls(), 0);
}

#[tokio::test]
async fn a_hole_in_the_last_items_input_is_found_before_the_first_call() {
    let world = office();
    let error = plan(&world, json!({"steps": [
        {"as": "w", "call": "write", "each": "[{id: 1}, {name: 'x'}]", "input": {"id": "${item.id}"}}
    ]}))
    .await
    .unwrap_err();
    assert!(
        error.contains("item 1") && error.contains("`item.id` is undefined; it has name"),
        "{error}"
    );
    assert_eq!(world.calls(), 0);
}

#[tokio::test(start_paused = true)]
async fn reading_calls_run_eight_at_once_and_answer_in_the_order_of_the_items() {
    let world = World::default()
        .tool("slow", true, |input| {
            Ok(json!({"n": input["n"]}).to_string())
        })
        .taking("slow", Duration::from_millis(800));
    let started = tokio::time::Instant::now();
    let text = plan(&world, json!({"steps": [
        {"as": "r", "call": "slow", "each": "Array.from({length: 20}, (_, i) => i)", "input": {"n": "${item}"}}
    ], "output": "r.map(x => x.n)"}))
    .await
    .unwrap();
    assert_eq!(json_of(&text), json!((0..20).collect::<Vec<_>>()));
    assert_eq!(world.most.load(Ordering::SeqCst), 8);
    assert!(
        started.elapsed() < Duration::from_millis(2_500),
        "{:?}",
        started.elapsed()
    );
}

#[tokio::test(start_paused = true)]
async fn reading_steps_that_do_not_need_one_another_run_at_once() {
    let slow = Duration::from_secs(1);
    let world = office()
        .taking("members", slow)
        .taking("text", slow)
        .taking("budget", slow)
        .taking("pick", slow);
    let started = tokio::time::Instant::now();
    plan(&world, json!({"steps": [
        {"as": "a", "call": "members"}, {"as": "b", "call": "text"}, {"as": "c", "call": "budget", "input": {"level": "x"}},
        {"as": "d", "call": "pick", "input": {"id": "${a[0].id}"}}
    ]}))
    .await
    .unwrap();
    assert!(
        started.elapsed() < Duration::from_millis(2_100),
        "{:?}",
        started.elapsed()
    );
    assert_eq!(world.most.load(Ordering::SeqCst), 3);
}

#[tokio::test(start_paused = true)]
async fn calls_that_change_something_run_alone_and_in_order() {
    let world = office()
        .taking("send", Duration::from_millis(50))
        .taking("members", Duration::from_millis(50));
    plan(
        &world,
        json!({"steps": [
            {"as": "a", "call": "members"},
            {"as": "s", "call": "send", "each": "[3, 1, 2]", "input": {"to": "${item}"}},
            {"as": "b", "call": "members"},
            {"as": "t", "call": "send", "input": {"to": "x"}}
        ]}),
    )
    .await
    .unwrap();
    assert_eq!(world.overlapped.load(Ordering::SeqCst), 0);
    assert_eq!(
        world.log(),
        [
            "members {}",
            "send {\"to\":3}",
            "send {\"to\":1}",
            "send {\"to\":2}",
            "members {}",
            "send {\"to\":\"x\"}",
        ]
    );
}

#[tokio::test]
async fn a_reading_call_that_fails_leaves_its_error_in_its_place_and_is_told_of() {
    let world = office();
    let text = plan(
        &world,
        json!({"steps": [
        {"as": "r", "call": "pick", "each": "[1, 2, 3]", "input": {"id": "${item}"}}
    ], "output": "r.filter(x => !x.error).map(x => x.id)"}),
    )
    .await
    .unwrap();
    assert!(text.starts_with("[1,3]"), "{text}");
    assert!(
        text.contains("[r: 1 of 3 calls failed") && text.contains("404 not found"),
        "{text}"
    );
}

#[tokio::test]
async fn a_change_that_fails_stops_the_plan_and_says_what_was_done() {
    let world = office();
    let kept = Mutex::new(Kept::default());
    let input = json!({"steps": [
        {"as": "a", "call": "members"},
        {"as": "w", "call": "write", "each": "[1, 2, 3, 4, 5]", "input": {"id": "${item}"}},
        {"as": "z", "call": "send", "input": {"to": "x"}}
    ]});
    let error = run_plan(&input, &world, &kept, ROOM, &Limits::default())
        .await
        .unwrap_err();
    assert!(
        error.contains("step `w` failed at item 2 of 5: 409 conflict"),
        "{error}"
    );
    assert!(error.contains("Call it as write(id: number)"), "{error}");
    assert!(
        error.contains("Done: a 1 of 1, w 2 of 5. What worked is kept"),
        "{error}"
    );
    assert_eq!(world.calls(), 4);
    let next = json!({"steps": [], "output": "w.length"});
    assert_eq!(
        run_plan(&next, &world, &kept, ROOM, &Limits::default())
            .await
            .unwrap(),
        "2"
    );
}

#[tokio::test]
async fn a_refusal_ends_the_plan_at_once() {
    let world = office();
    let error = plan(
        &world,
        json!({"steps": [
            {"as": "r", "call": "refused", "each": "Array.from({length: 50}, (_, i) => i)"},
            {"as": "s", "call": "send", "input": {"to": "x"}}
        ]}),
    )
    .await
    .unwrap_err();
    assert!(error.contains("the guard rail refused this"), "{error}");
    assert!(world.calls() <= 8 && !world.log().iter().any(|call| call.starts_with("send")));
}

#[tokio::test]
async fn a_step_starts_from_a_kept_result_without_a_call() {
    let world = office();
    for id in [json!("812"), json!(812)] {
        let text = plan(
            &world,
            json!({"steps": [{"as": "r", "result": id}], "output": "r.items.length"}),
        )
        .await
        .unwrap();
        assert_eq!(text, "3");
    }
    assert_eq!(world.calls(), 0);
    for (step, saying) in [
        (json!({"result": "9"}), "no result 9 in this conversation"),
        (json!({"result": "m41.0"}), "over the 1 MiB"),
        (json!({"result": ["812"]}), "the id a cut names"),
        (json!({"result": "812", "call": "text"}), "calls nothing"),
    ] {
        let error = plan(&world, json!({"steps": [step]})).await.unwrap_err();
        assert!(error.contains(saying), "{error}");
    }
}
