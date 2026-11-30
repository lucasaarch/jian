//! What a plan may not pass: calls, results, output and time; and that dropping one ends it.

use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::{Value, json};

use super::fakes::{ROOM, World, office, plan};
use super::kept::{Kept, RUN_CALLS};
use super::run::{Limits, run_plan};

#[tokio::test]
async fn a_plan_and_a_run_make_no_more_calls_than_they_may() {
    let world = office();
    let over = json!({"steps": [
        {"as": "s", "call": "send", "each": "Array.from({length: 101}, (_, i) => i)", "input": {"to": "${item}"}}
    ]});
    let error = plan(&world, over).await.unwrap_err();
    assert!(
        error.contains("101 calls and 100 are left") && error.contains(".slice"),
        "{error}"
    );
    assert_eq!(world.calls(), 0);

    let hundred = json!({"steps": [
        {"as": "a", "call": "text"},
        {"as": "r", "call": "text", "each": "Array.from({length: 99}, (_, i) => i)"}
    ], "output": "r.length"});
    let kept = Mutex::new(Kept::default());
    for _ in 0..RUN_CALLS / 100 {
        run_plan(&hundred, &world, &kept, ROOM, &Limits::default())
            .await
            .unwrap();
    }
    let error = run_plan(&hundred, &world, &kept, ROOM, &Limits::default())
        .await
        .unwrap_err();
    assert!(error.contains("all the calls they may"), "{error}");
    assert_eq!(world.calls(), RUN_CALLS as usize);
}

/// Steps that run side by side each have room for themselves and not for both.
#[tokio::test]
async fn steps_side_by_side_do_not_pass_the_runs_calls_together() {
    let world = office();
    let kept = Mutex::new(Kept::default());
    for _ in 0..RUN_CALLS - 60 {
        kept.lock().unwrap().called();
    }
    let fifty = "Array.from({length: 50}, (_, i) => i)";
    let input = json!({"steps": [
        {"as": "a", "call": "text", "each": fifty}, {"as": "b", "call": "text", "each": fifty}
    ]});
    let error = run_plan(&input, &world, &kept, ROOM, &Limits::default())
        .await
        .unwrap_err();
    assert!(error.contains("all the calls they may"), "{error}");
    assert_eq!(world.calls(), 60);
}

#[tokio::test]
async fn results_that_are_too_much_are_not_held() {
    let world = World::default()
        .tool("half", true, |_| Ok("x".repeat(900_000)))
        .tool("over", true, |_| Ok("x".repeat(1_100_000)))
        .tool("change", false, |_| Ok("é".repeat(1_000_000)))
        .tool("deep", true, |_| Ok("[".repeat(5_000) + &"]".repeat(5_000)))
        .tool("wide", true, |_| Ok(format!("[{}0]", "0,".repeat(300_000))));
    let many = json!({"steps": [{"as": "r", "call": "half", "each": "Array.from({length: 40}, (_, i) => i)"}]});
    let error = plan(&world, many).await.unwrap_err();
    assert!(error.contains("16 MiB in what its calls return"), "{error}");
    let error = plan(&world, json!({"steps": [{"as": "r", "call": "over"}]}))
        .await
        .unwrap_err();
    assert!(error.contains("ask for a page"), "{error}");
    // What changed something did: its answer is cut, and it is not told as a failure.
    let text = plan(
        &world,
        json!({"steps": [{"as": "r", "call": "change"}], "output": "r.length"}),
    )
    .await
    .unwrap();
    assert_eq!(text, "524288");
    for name in ["deep", "wide"] {
        let text = plan(
            &world,
            json!({"steps": [{"as": "r", "call": name}], "output": "typeof r"}),
        )
        .await
        .unwrap();
        assert_eq!(text, "string", "{name}");
    }
}

#[tokio::test]
async fn an_output_over_its_room_is_kept_and_described() {
    let world = office().tool("large", true, |_| {
        Ok(json!(vec!["abcdefgh"; 20_000]).to_string())
    });
    let kept = Mutex::new(Kept::default());
    let input = json!({"steps": [{"as": "l", "call": "large"}], "output": "l.map(x => ({x}))"});
    let text = run_plan(&input, &world, &kept, 2_000, &Limits::default())
        .await
        .unwrap();
    assert!(
        text.contains("It is kept as `output`: [20000 of {x: \"abcdefgh\"}]"),
        "{text}"
    );
    let next = json!({"steps": [], "output": "output.slice(0, 1)"});
    let text = run_plan(&next, &world, &kept, 2_000, &Limits::default())
        .await
        .unwrap();
    assert_eq!(text, "[{\"x\":\"abcdefgh\"}]");
    // Little to hold and endless to write out.
    let next = json!({"steps": [], "output": "Array.from({length: 60}, (_, i) => i).reduce((l, _) => [l, l], [1])"});
    let text = run_plan(&next, &world, &kept, 2_000, &Limits::default())
        .await
        .unwrap();
    assert!(
        text.contains("16 MiB in what it keeps") && text.len() <= 2_000,
        "{text}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_plan_that_takes_too_long_is_ended_and_an_unanswered_change_is_said() {
    let world = office().taking("send", Duration::from_secs(50));
    let error = plan(
        &world,
        json!({"steps": [
            {"as": "s", "call": "send", "each": "[1, 2, 3, 4]", "input": {"to": "${item}"}}
        ]}),
    )
    .await
    .unwrap_err();
    assert!(error.contains("ran past its 120 seconds"), "{error}");
    assert!(
        error.contains("s 2 of 4 (one more was sent and did not answer"),
        "{error}"
    );
    assert_eq!(world.now.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_plan_that_is_dropped_leaves_nothing_running() {
    let world = Arc::new(
        office()
            .taking("text", Duration::from_secs(3_600))
            .taking("members", Duration::ZERO),
    );
    let inside = world.clone();
    let task = tokio::spawn(async move {
        let kept = Mutex::new(Kept::default());
        let input = json!({"steps": [
            {"as": "a", "call": "members"},
            {"as": "r", "call": "text", "each": "Array.from({length: 30}, (_, i) => i + a.length)"},
            {"as": "s", "call": "send", "input": {"to": "x"}}
        ]});
        run_plan(&input, &*inside, &kept, ROOM, &Limits::default()).await
    });
    while world.now.load(Ordering::SeqCst) < 8 {
        world.started.notified().await;
    }
    task.abort();
    assert!(task.await.unwrap_err().is_cancelled());
    assert_eq!(
        world.now.load(Ordering::SeqCst),
        0,
        "every call was dropped with the plan"
    );
    let calls = world.calls();
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(world.calls(), calls, "and none was made after");
    assert_eq!(calls, 9);
}

/// Plans of any shape, against tools that answer in any way, never pass a limit.
#[tokio::test(start_paused = true)]
async fn plans_made_at_random_stay_within_every_limit() {
    let mut seed = 7_u64;
    let mut roll = move |sides: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % sides
    };
    let (mut worked, mut stopped) = (0, 0);
    for _ in 0..400 {
        let world = office()
            .taking("text", Duration::from_secs(roll(9)))
            .taking("send", Duration::from_secs(roll(3)));
        let tools = [
            "members", "text", "send", "pick", "write", "expenses", "refused",
        ];
        let count = roll(9);
        let steps: Vec<Value> = (0..count)
            .map(|at| {
                let sides = if roll(6) == 0 { 7 } else { 6 };
                let tool = tools[roll(sides) as usize];
                let mut step = json!({"as": format!("n{at}"), "call": tool});
                step["input"] = json!({"to": "x", "id": "${[1, 2, 3][0] + 0}", "user": 1});
                match roll(4) {
                    0 => {
                        step["each"] =
                            json!(format!("Array.from({{length: {}}}, (_, i) => i)", roll(60)));
                    }
                    1 if at > 0 => {
                        step["each"] = json!(format!("[n{}, 1]", roll(at)));
                        step["input"]["id"] = json!("${index + 1}");
                    }
                    _ => {}
                }
                step
            })
            .collect();
        let room = 500 + roll(4_000) as usize;
        let mut input = json!({"steps": steps});
        if count > 0 && roll(2) == 0 {
            input["output"] = json!("[n0, n0, n0].map(x => JSON.stringify(x))");
        }
        let kept = Mutex::new(Kept::default());
        let started = tokio::time::Instant::now();
        let result = run_plan(&input, &world, &kept, room, &Limits::default()).await;
        assert!(world.calls() <= 100, "{input}");
        assert!(world.most.load(Ordering::SeqCst) <= 8, "{input}");
        assert_eq!(world.overlapped.load(Ordering::SeqCst), 0, "{input}");
        assert_eq!(world.now.load(Ordering::SeqCst), 0, "{input}");
        assert!(started.elapsed() <= Duration::from_secs(121), "{input}");
        let text = match &result {
            Ok(text) => {
                worked += 1;
                text
            }
            Err(text) => {
                stopped += 1;
                text
            }
        };
        assert!(
            text.len() <= room + 1_500,
            "{} over {room}: {text}",
            text.len()
        );
    }
    assert!(worked > 50 && stopped > 50, "{worked} {stopped}");
}
