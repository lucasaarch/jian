//! Gemini's thought signatures and call ids. Gemini 3 and newer refuse a request in which a step
//! of the turn comes back without the signature it was given. Against a fake; no provider is
//! called.

use jian_core::ProviderKind;
use jian_llm::{Event, Message, Part, Request, Role, TextBlock};
use serde_json::{Value, json};

use crate::support::{Fake, Reply, all_ok, ask, drain, provider};

fn chunk(parts: &Value, last: bool) -> String {
    let mut candidate = json!({ "content": { "role": "model", "parts": parts } });
    if last {
        candidate["finishReason"] = json!("STOP");
    }
    format!("data: {}\n\n", json!({ "candidates": [candidate] }))
}

/// What the model says, and the body of the request that answers it.
async fn exchange(request: &Request, said: &str) -> (Vec<Event>, Value) {
    let fake = Fake::start(vec![Reply::sse(said, 64)]).await;
    let stream = provider(ProviderKind::Google, &fake.url)
        .stream(request)
        .await;
    let events = all_ok(drain(stream.unwrap()).await);
    let mut body = Value::Null;
    fake.seen(0, |seen| body = seen.body.clone());
    (events, body)
}

/// The parts of an answer, as the agent loop keeps them.
fn kept(events: &[Event]) -> Vec<Part> {
    let mut parts = Vec::new();
    for event in events {
        match event {
            Event::Text(text) => parts.push(Part::Text(TextBlock::new(text.clone()))),
            Event::Thinking(text) => parts.push(Part::Thinking {
                text: text.clone(),
                signature: None,
            }),
            Event::ThinkingSignature(sign) => match parts.last_mut() {
                Some(Part::Thinking { signature, .. }) if signature.is_none() => {
                    *signature = Some(sign.clone());
                }
                _ => parts.push(Part::Thinking {
                    text: String::new(),
                    signature: Some(sign.clone()),
                }),
            },
            Event::ToolCall(call) => parts.push(Part::ToolUse {
                id: call.id.clone(),
                name: call.name.clone(),
                input: call.input.clone(),
            }),
            _ => {}
        }
    }
    parts
}

fn model_parts(body: &Value) -> Value {
    let contents = body["contents"].as_array().unwrap();
    let said = contents.iter().find(|content| content["role"] == "model");
    said.unwrap()["parts"].clone()
}

fn answer(id: &str) -> Message {
    Message {
        role: Role::User,
        parts: vec![Part::ToolResult {
            id: id.to_owned(),
            text: "ok".to_owned(),
            is_error: false,
        }],
    }
}

#[tokio::test]
async fn a_step_goes_back_with_the_signatures_and_the_ids_it_came_with() {
    let said = [
        chunk(&json!([{ "text": "Let me see.", "thought": true }]), false),
        chunk(&json!([{ "text": "Looking." }]), false),
        chunk(
            &json!([
                { "functionCall": { "id": "fc-a", "name": "one", "args": { "x": 1 } }, "thoughtSignature": "SIG-A" },
                { "functionCall": { "id": "fc-b", "name": "two", "args": {} } },
            ]),
            true,
        ),
    ]
    .concat();
    let mut request = ask();
    request.model = "gemini-3.8-flash".to_owned();
    let (events, _) = exchange(&request, &said).await;
    request.messages.push(Message {
        role: Role::Assistant,
        parts: kept(&events),
    });
    let mut answers = answer("fc-a");
    answers.parts.extend(answer("fc-b").parts);
    request.messages.push(answers);
    let (_, body) = exchange(&request, &said).await;
    assert_eq!(
        model_parts(&body),
        json!([
            { "text": "Looking." },
            { "functionCall": { "id": "fc-a", "name": "one", "args": { "x": 1 } }, "thoughtSignature": "SIG-A" },
            { "functionCall": { "id": "fc-b", "name": "two", "args": {} } },
        ])
    );
    let results = &body["contents"][2]["parts"];
    assert_eq!(results[0]["functionResponse"]["id"], "fc-a");
    assert_eq!(results[1]["functionResponse"]["id"], "fc-b");
    assert_eq!(results[1]["functionResponse"]["name"], "two");
}

#[tokio::test]
async fn the_signature_of_an_answer_in_words_goes_back_too() {
    for last in [
        json!([{ "text": "Done.", "thoughtSignature": "SIG-T" }]),
        json!([{ "text": "Done." }, { "text": "", "thoughtSignature": "SIG-T" }]),
    ] {
        let mut request = ask();
        request.model = "gemini-4-neon".to_owned();
        let said = chunk(&last, true);
        let (events, _) = exchange(&request, &said).await;
        request.messages.push(Message {
            role: Role::Assistant,
            parts: kept(&events),
        });
        request.messages.push(Message::user("go on"));
        let (_, body) = exchange(&request, &said).await;
        assert_eq!(
            model_parts(&body),
            json!([{ "text": "Done." }, { "text": "", "thoughtSignature": "SIG-T" }])
        );
    }
}

/// A call Gemini did not make, or whose signature was lost: without one in its place the request
/// is refused.
#[tokio::test]
async fn a_call_with_no_signature_of_geminis_says_so_where_signatures_are_checked() {
    for (model, checked) in [
        ("gemini-4-hydrogen", true),
        ("gemini-3.1-pro-preview", true),
        ("gemini-2.5-pro", false),
    ] {
        let mut request = ask();
        model.clone_into(&mut request.model);
        let tool = |id: &str| Part::ToolUse {
            id: id.to_owned(),
            name: "one".to_owned(),
            input: json!({}),
        };
        request.messages.push(Message {
            role: Role::Assistant,
            parts: vec![
                // Another provider's is not one.
                Part::Thinking {
                    text: String::new(),
                    signature: Some("EqQBCkYIBxgC".to_owned()),
                },
                tool("load_7"),
                tool("load_8"),
            ],
        });
        request.messages.push(answer("load_7"));
        let (_, body) = exchange(&request, &chunk(&json!([{ "text": "hi" }]), true)).await;
        let parts = model_parts(&body);
        let signed = |at: usize| parts[at].get("thoughtSignature").cloned();
        let dummy = checked.then(|| json!("skip_thought_signature_validator"));
        assert_eq!(signed(0), dummy, "{model}");
        assert_eq!(signed(1), None, "{model}");
        assert!(!body.to_string().contains("EqQBCkYIBxgC"));
    }
}

/// What a call started or loaded is known by its id.
#[tokio::test]
async fn two_answers_never_give_their_calls_the_same_id() {
    let mut request = ask();
    request.model = "gemini-2.5-pro".to_owned();
    let said = chunk(
        &json!([
            { "functionCall": { "name": "one", "args": {} } },
            { "functionCall": { "name": "one", "args": {} } },
        ]),
        true,
    );
    let mut ids = Vec::new();
    for _ in 0..3 {
        for event in exchange(&request, &said).await.0 {
            if let Event::ToolCall(call) = event {
                ids.push(call.id);
            }
        }
    }
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 6, "{ids:?}");
}
