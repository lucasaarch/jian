//! `ask` in a run: the run is over once the person was asked, and only they go on from there.

use super::*;

fn ask(id: &str, labels: &[&str]) -> Vec<Script> {
    let options: Vec<_> = labels
        .iter()
        .map(|label| json!({ "label": label }))
        .collect();
    let questions = json!([{ "question": "Which one?", "options": options }]);
    call(id, "ask", json!({ "questions": questions }))
}

#[tokio::test]
async fn a_run_ends_on_its_question_and_the_next_one_reads_both_it_and_the_answer() {
    let set = setup().await;
    let turns = vec![ask("c1", &["Conference", "Williams"])];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Asked);
    // Asking is the end of it: the model is not called once more to say that it asked.
    assert_eq!(parts.provider.requests().len(), 1);
    end_run(&set, &set.run).await;

    let run = another_run(&set, "Williams").await;
    let parts = Parts::new(&set, vec![say("Good.")], FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run_from(&slot, &run).await, Outcome::Done);
    let read = format!("{:?}", parts.provider.requests()[0].messages);
    assert!(
        read.contains("Which one?") && read.contains("Williams"),
        "{read}"
    );
    set.test.stop().await;
}

#[tokio::test]
async fn a_question_that_cannot_be_shown_goes_back_to_the_model() {
    let set = setup().await;
    let turns = vec![ask("c1", &["Only"]), say("Then I choose.")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    assert_eq!(parts.run(&slot).await, Outcome::Done);
    let told = format!("{:?}", super::results(&parts));
    assert!(told.contains("2 to 6 options"), "{told}");
    set.test.stop().await;
}

/// What someone wrote while the model asked may be the answer already.
#[tokio::test]
async fn what_was_written_meanwhile_is_read_before_anyone_is_waited_for() {
    let set = setup().await;
    let gate = Gate::new();
    let mut first = vec![Script::Gate(gate.clone())];
    first.extend(ask("c1", &["A", "B"]));
    let turns = vec![first, say("A it is.")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    let slot = parts.slot();
    let (outcome, ()) = tokio::join!(parts.run(&slot), async {
        gate.reached.notified().await;
        say_as(&set.test, &set.side, &set.viewer, &set.thread, "take A").await;
        gate.release.notify_one();
    });
    assert_eq!(outcome, Outcome::Done);
    let requests = parts.provider.requests();
    assert!(format!("{:?}", requests[1].messages).contains("take A"));
    set.test.stop().await;
}
