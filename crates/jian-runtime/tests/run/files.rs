//! Files someone attached, as a run's model is shown them: with the message that brings them, in
//! the turn that answers it, and by `read_result` after that.

use jian_llm::Request;
use jian_store::Attachment;

use super::*;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nimage";

async fn attach(set: &Setup, name: &str, bytes: &[u8]) -> Attachment {
    let (db, ctx) = (&set.test.db, &set.side.ctx);
    let file = db
        .add_attachment(ctx, &set.viewer, &set.thread, name, None, bytes)
        .await
        .unwrap()
        .unwrap();
    let new = NewMessage {
        parts: MessageParts::new(vec![file.part()]).unwrap(),
        reply_to: None,
        client_key: None,
    };
    let posted = db.post_message(ctx, &set.viewer, &set.thread, new).await;
    posted.unwrap().unwrap();
    file
}

fn images(request: &Request) -> usize {
    let parts = request.messages.iter().flat_map(|message| &message.parts);
    parts
        .filter(|part| matches!(part, Part::Image { media_type, .. } if media_type == "image/png"))
        .count()
}

fn words(request: &Request) -> String {
    let parts = request.messages.iter().flat_map(|message| &message.parts);
    parts
        .filter_map(|part| match part {
            Part::Text(block) => Some(block.text.as_str()),
            Part::ToolResult { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[tokio::test]
async fn an_image_is_shown_in_its_turn_and_after_it_only_when_it_is_asked_for() {
    let set = setup().await;
    let file = attach(&set, "shot.png", PNG).await;
    let parts = Parts::new(&set, vec![say("a cat")], FakeMachineScript::default());
    assert_eq!(parts.run(&parts.slot()).await, Outcome::Done);
    let request = parts.provider.requests().remove(0);
    assert_eq!(images(&request), 1);
    assert!(words(&request).contains(&format!("[file {}: shot.png, image/png", file.id)));
    end_run(&set, &set.run).await;

    let run = another_run(&set, "what colour was it?").await;
    let again = json!({ "id": file.id.as_str() });
    let turns = vec![call("c1", "read_result", again), say("grey")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    assert_eq!(parts.run_from(&parts.slot(), &run).await, Outcome::Done);
    let requests = parts.provider.requests();
    assert_eq!((images(&requests[0]), images(&requests[1])), (0, 1));
    assert!(words(&requests[0]).contains("shot.png"));
    // After the result: a provider wants a call's result before anything else.
    let last = &requests[1].messages.last().unwrap().parts;
    assert!(matches!(
        last[0],
        Part::ToolResult {
            is_error: false,
            ..
        }
    ));
    assert!(matches!(last[1], Part::Image { .. }));
    set.test.stop().await;
}

#[tokio::test]
async fn a_model_that_reads_no_images_is_told_there_is_one() {
    let set = setup().await;
    let file = attach(&set, "shot.png", PNG).await;
    let again = json!({ "id": file.id.as_str() });
    let turns = vec![call("c1", "read_result", again), say("I cannot see it")];
    let mut parts = Parts::new(&set, turns, FakeMachineScript::default());
    parts.images = false;
    assert_eq!(parts.run(&parts.slot()).await, Outcome::Done);
    for request in parts.provider.requests() {
        assert_eq!(images(&request), 0);
        assert!(words(&request).contains("you do not read images"));
    }
    set.test.stop().await;
}

#[tokio::test]
async fn text_is_shown_up_to_its_room_and_the_rest_is_read_by_its_id() {
    let set = setup().await;
    let long = format!("the start\n{}the end", "line of text\n".repeat(10_000));
    let file = attach(&set, "log.txt", long.as_bytes()).await;
    let end = json!({ "id": file.id.as_str(), "find": "the end" });
    let turns = vec![call("c1", "read_result", end), say("read")];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    assert_eq!(parts.run(&parts.slot()).await, Outcome::Done);
    let requests = parts.provider.requests();
    let first = words(&requests[0]);
    assert!(first.contains("the start") && !first.contains("the end"));
    assert!(first.contains(&format!("read_result id={} offset=", file.id)));
    let (found, error) = results(&parts).remove(0);
    assert!(!error && found.contains("the end"), "{found}");
    set.test.stop().await;
}

#[tokio::test]
async fn of_another_file_only_the_line_is_told_and_another_threads_is_not_read() {
    let set = setup().await;
    let file = attach(&set, "a.zip", b"PK\0\x01").await;
    let elsewhere = setup_thread(&set).await;
    let theirs = set
        .test
        .db
        .add_attachment(
            &set.side.ctx,
            &set.viewer,
            &elsewhere,
            "s.txt",
            None,
            b"secret",
        )
        .await
        .unwrap()
        .unwrap();
    let new = NewMessage {
        parts: MessageParts::new(vec![theirs.part()]).unwrap(),
        reply_to: None,
        client_key: None,
    };
    let db = &set.test.db;
    let posted = db.post_message(&set.side.ctx, &set.viewer, &elsewhere, new);
    posted.await.unwrap().unwrap();
    let read = |id: &str, n: &str| call(n, "read_result", json!({ "id": id }));
    let turns = vec![
        read(file.id.as_str(), "c1"),
        read(theirs.id.as_str(), "c2"),
        say("no"),
    ];
    let parts = Parts::new(&set, turns, FakeMachineScript::default());
    assert_eq!(parts.run(&parts.slot()).await, Outcome::Done);
    assert!(words(&parts.provider.requests()[0]).contains("a.zip"));
    for (text, error) in results(&parts) {
        assert!(error && !text.contains("secret"), "{text}");
    }
    set.test.stop().await;
}

async fn setup_thread(set: &Setup) -> ThreadId {
    let new = NewThread {
        kind: ThreadKind::Group,
        title: None,
        members: Vec::new(),
        agents: vec![set.agent.clone()],
    };
    let made = set.test.db.create_thread(&set.side.ctx, &set.viewer, &new);
    made.await.unwrap().unwrap().id
}
