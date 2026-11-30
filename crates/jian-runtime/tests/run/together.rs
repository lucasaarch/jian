//! Reading calls of one step run side by side, in the run's own task, and nothing else does.

use std::sync::atomic::Ordering;

use super::fakes::{Does, World, calls, parts, results, with};
use super::*;

#[tokio::test]
async fn two_reads_of_a_step_are_in_flight_at_once_and_answer_in_their_order() {
    let set = setup().await;
    let world = World::new();
    let tools = with(&world, &[("look", Does::ReadTogether)]);
    let turns = vec![calls(&[("c1", "look"), ("c2", "look")]), say("done")];
    let parts = parts(&set, tools, turns);
    let slot = parts.slot();
    // Alone, the first would wait for the second for ever.
    let ran = tokio::time::timeout(Duration::from_secs(30), parts.run(&slot)).await;
    assert_eq!(ran.unwrap(), Outcome::Done);
    let given = results(&parts.provider.requests()[1]);
    let ids: Vec<&str> = given.iter().map(|(id, _, _)| id.as_str()).collect();
    assert_eq!(ids, ["c1", "c2"]);
    // Each is told with how long it took.
    let timed = thread_parts(&set).await.into_iter().flat_map(|(_, p)| p);
    let timed = timed.filter(|p| matches!(p, MessagePart::ToolResult { ms: Some(_), .. }));
    assert_eq!(timed.count(), 2);
    set.test.stop().await;
}

#[tokio::test]
async fn a_write_between_two_reads_is_a_barrier() {
    let set = setup().await;
    let world = World::new();
    let tools = with(&world, &[("look", Does::Read), ("change", Does::Write)]);
    let turns = vec![
        calls(&[("c1", "look"), ("c2", "change"), ("c3", "look")]),
        say("done"),
    ];
    let parts = parts(&set, tools, turns);
    assert_eq!(parts.run(&parts.slot()).await, Outcome::Done);
    let given = results(&parts.provider.requests()[1]);
    let texts: Vec<&str> = given.iter().map(|(_, text, _)| text.as_str()).collect();
    assert_eq!(texts, ["old", "new", "new"]);
    set.test.stop().await;
}

#[tokio::test]
async fn a_stop_drops_every_call_that_was_in_flight() {
    let set = setup().await;
    let world = World::new();
    let tools = with(&world, &[("look", Does::Hang)]);
    let parts = parts(&set, tools, vec![calls(&[("c1", "look"), ("c2", "look")])]);
    let slot = parts.slot();
    {
        let mut run = std::pin::pin!(parts.run(&slot));
        while world.now.load(Ordering::SeqCst) < 2 {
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
async fn a_refused_read_does_not_run_and_the_one_beside_it_does() {
    let set = setup().await;
    let world = World::new();
    let tools = with(&world, &[("look", Does::Read)]);
    let mut turn = calls(&[("c1", "look"), ("c2", "look")]);
    if let Script::Event(Event::ToolCall(call)) = &mut turn[0] {
        call.input = json!({ "query": "drop database shop" });
    }
    let parts = parts(&set, tools, vec![turn, say("done")]);
    assert_eq!(parts.run(&parts.slot()).await, Outcome::Done);
    let given = results(&parts.provider.requests()[1]);
    assert!(given[0].2 && given[0].1.contains("guard rail"), "{given:?}");
    assert_eq!(given[1].1, "old");
    assert_eq!(world.calls.lock().unwrap().len(), 1);
    set.test.stop().await;
}
