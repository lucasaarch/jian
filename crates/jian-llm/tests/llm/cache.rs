//! What a request says so that its prefix is read from the provider's cache instead of paid for
//! again, and how hard it asks the model to think. Against a fake; no provider is called.

use jian_core::ProviderKind;
use jian_llm::{
    Cache, CacheHold, Effort, Event, Message, Part, Request, Role, TextBlock, ToolSpec,
};
use serde_json::{Value, json};

use crate::support::{Fake, Reply, all_ok, ask, drain, http};

const DONE: &str = "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n";

/// A turn in the middle of a run: the thread's history, its mark, this turn and two tool steps.
fn turn() -> Request {
    let mut request = ask();
    request.system = vec![
        TextBlock::new("Who you are."),
        TextBlock::cached("How Jian works."),
    ];
    request.tools = vec![ToolSpec {
        name: "shell".to_owned(),
        description: String::new(),
        input_schema: json!({ "type": "object" }),
        cache: false,
    }];
    let assistant = |parts| Message {
        role: Role::Assistant,
        parts,
    };
    let called = |id: &str| {
        assistant(vec![
            Part::Thinking {
                text: String::new(),
                signature: Some(format!("sig-{id}")),
            },
            Part::ToolUse {
                id: id.to_owned(),
                name: "shell".to_owned(),
                input: json!({}),
            },
        ])
    };
    let answered = |id: &str| Message {
        role: Role::User,
        parts: vec![Part::ToolResult {
            id: id.to_owned(),
            text: "ok".to_owned(),
            is_error: false,
        }],
    };
    request.messages = vec![
        Message::user("an earlier question"),
        assistant(vec![Part::Text(TextBlock::cached("an earlier answer"))]),
        Message::user("the time, and this question"),
        called("a"),
        answered("a"),
        called("b"),
        answered("b"),
    ];
    request.params.cache = Some(Cache {
        hold: CacheHold::Hour,
        key: "agent-1".to_owned(),
    });
    request
}

async fn sent(kind: ProviderKind, request: &Request, done: &str) -> (Value, Option<String>) {
    let fake = Fake::start(vec![Reply::sse(done, 4096)]).await;
    let provider = jian_llm::connect(kind, "key", Some(&fake.url), &http()).unwrap();
    drain(provider.stream(request).await.unwrap()).await;
    let mut seen = (Value::Null, None);
    fake.seen(0, |call| {
        let grok = call.headers.get("x-grok-conv-id");
        seen = (
            call.body.clone(),
            grok.map(|v| v.to_str().unwrap().to_owned()),
        );
    });
    seen
}

/// Every mark in the body, by where it is.
fn marks(body: &Value) -> Vec<String> {
    let mut found = Vec::new();
    for (i, block) in body["system"].as_array().unwrap().iter().enumerate() {
        if block.get("cache_control").is_some() {
            found.push(format!("system {i}"));
        }
    }
    for (i, message) in body["messages"].as_array().unwrap().iter().enumerate() {
        for block in message["content"].as_array().unwrap() {
            if let Some(mark) = block.get("cache_control") {
                // The history is for the next turn; the newest messages are for the next step.
                let held = if block["text"] == "an earlier answer" {
                    json!({ "type": "ephemeral", "ttl": "1h" })
                } else {
                    json!({ "type": "ephemeral" })
                };
                assert_eq!(*mark, held);
                found.push(format!("message {i} {}", block["type"].as_str().unwrap()));
            }
        }
    }
    found
}

#[tokio::test]
async fn a_run_marks_its_prompt_its_history_and_its_last_two_messages_and_no_more() {
    let mut first = turn();
    first.messages = vec![Message::user("hello")];
    // Four is all Anthropic takes. A thinking block cannot carry one: the call after it does.
    // The first message of a thread is marked once.
    let rows: [(_, &[&str]); 2] = [
        (
            turn(),
            &[
                "system 1",
                "message 1 text",
                "message 5 tool_use",
                "message 6 tool_result",
            ],
        ),
        (first, &["system 1", "message 0 text"]),
    ];
    for (request, expected) in rows {
        let (body, _) = sent(ProviderKind::Anthropic, &request, DONE).await;
        assert_eq!(marks(&body), expected);
    }
    // Without a hold nothing is marked but what the caller marked itself, and for five minutes.
    let mut plain = turn();
    plain.params.cache = None;
    let (body, _) = sent(ProviderKind::Anthropic, &plain, DONE).await;
    assert_eq!(
        body["system"][1]["cache_control"],
        json!({ "type": "ephemeral" })
    );
    assert!(
        body["messages"][6]["content"][0]
            .get("cache_control")
            .is_none()
    );
}

#[tokio::test]
async fn thinking_goes_back_as_it_came_before_the_call_it_led_to() {
    let (body, _) = sent(ProviderKind::Anthropic, &turn(), DONE).await;
    let step = &body["messages"][3]["content"];
    assert_eq!(
        step[0],
        json!({ "type": "thinking", "thinking": "", "signature": "sig-a" })
    );
    assert_eq!(step[1]["type"], "tool_use");
}

/// A thinking budget is refused by every Claude since 4.7, and a level by those before 4.6.
#[tokio::test]
async fn each_claude_is_asked_to_think_the_way_it_takes() {
    for (model, adaptive) in [
        ("claude-opus-5-5", true),
        ("claude-haiku-5-5", true),
        ("claude-fable-5-2", true),
        ("claude-sonnet-5", true),
        ("claude-opus-4-7", true),
        ("claude-opus-4-6", true),
        ("claude-sonnet-4-6", true),
        ("claude-opus-4-5-20251101", false),
        ("claude-haiku-4-5-20251001", false),
    ] {
        let mut request = turn();
        request.model = model.to_owned();
        request.params.max_tokens = 32_000;
        request.params.effort = Some(Effort::Low);
        let (body, _) = sent(ProviderKind::Anthropic, &request, DONE).await;
        if adaptive {
            assert_eq!(body["thinking"], json!({ "type": "adaptive" }), "{model}");
            assert_eq!(body["output_config"], json!({ "effort": "low" }), "{model}");
        } else {
            assert_eq!(body["thinking"]["budget_tokens"], 2048, "{model}");
            assert!(body.get("output_config").is_none(), "{model}");
        }
        assert!(body.get("temperature").is_none());
    }
}

const RESPONSES_DONE: &str = "data: {\"type\":\"response.output_item.done\",\"output_index\":0,\"item\":{\"type\":\"reasoning\",\"id\":\"rs_1\",\"summary\":[],\"encrypted_content\":\"ENC\"}}\n\n\
data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}}\n\n";

#[tokio::test]
async fn openai_is_given_the_cache_key_and_its_own_reasoning_back() {
    let mut request = turn();
    request.params.effort = Some(Effort::Low);
    let (body, _) = sent(ProviderKind::OpenAi, &request, RESPONSES_DONE).await;
    assert_eq!(body["prompt_cache_key"], "agent-1");
    assert_eq!(body["include"], json!(["reasoning.encrypted_content"]));

    // What it thought comes as an event, whole, and goes back as the item it was.
    let fake = Fake::start(vec![Reply::sse(RESPONSES_DONE, 4096)]).await;
    let provider =
        jian_llm::connect(ProviderKind::OpenAi, "key", Some(&fake.url), &http()).unwrap();
    let events = all_ok(drain(provider.stream(&request).await.unwrap()).await);
    let Some(Event::ThinkingSignature(signature)) = events.first().cloned() else {
        panic!("{events:?}");
    };
    request.messages = vec![
        Message::user("hello"),
        Message {
            role: Role::Assistant,
            parts: vec![
                Part::Thinking {
                    text: String::new(),
                    signature: Some(signature),
                },
                Part::ToolUse {
                    id: "a".to_owned(),
                    name: "shell".to_owned(),
                    input: json!({}),
                },
            ],
        },
    ];
    let (body, _) = sent(ProviderKind::OpenAi, &request, RESPONSES_DONE).await;
    assert_eq!(
        body["input"][1],
        json!({ "type": "reasoning", "id": "rs_1", "summary": [], "encrypted_content": "ENC" })
    );
    assert_eq!(body["input"][2]["type"], "function_call");

    // A model that was not asked to think is not asked for its thinking either, and what is not
    // OpenAI's own is never sent to it.
    let (body, _) = sent(ProviderKind::OpenAi, &turn(), RESPONSES_DONE).await;
    assert!(body.get("include").is_none());
    assert!(
        body["input"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["type"] != "reasoning")
    );
}

const CHAT_DONE: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";

/// xAI reads its cache only for a conversation it can tell from the others.
#[tokio::test]
async fn only_xai_is_told_which_conversation_it_is() {
    let (_, grok) = sent(ProviderKind::Xai, &turn(), CHAT_DONE).await;
    assert_eq!(grok.as_deref(), Some("agent-1"));
    let (_, other) = sent(ProviderKind::OpenAiCompatible, &turn(), CHAT_DONE).await;
    assert_eq!(other, None);
}

/// A model that has no fast mode refuses the whole request, so only those that do are asked.
#[tokio::test]
async fn fast_is_asked_for_in_each_vendors_own_words() {
    for (kind, model, fast) in [
        (ProviderKind::Anthropic, "claude-opus-5-5", true),
        (ProviderKind::Anthropic, "claude-fable-5-2", true),
        (ProviderKind::Anthropic, "claude-haiku-5-5", false),
        (ProviderKind::Anthropic, "claude-opus-4-8", false),
        (ProviderKind::OpenAi, "gpt-6-luna", true),
        (ProviderKind::OpenAi, "o9", false),
        (ProviderKind::Xai, "gpt-like", false),
    ] {
        assert_eq!(jian_llm::takes_fast(kind, model), fast, "{model}");
    }
    let mut request = turn();
    request.params.fast = true;
    let (body, _) = sent(ProviderKind::Anthropic, &request, DONE).await;
    assert_eq!(body["speed"], "fast");
    let (body, _) = sent(ProviderKind::OpenAi, &request, RESPONSES_DONE).await;
    assert_eq!(body["service_tier"], "priority");
    let (body, _) = sent(ProviderKind::Anthropic, &turn(), DONE).await;
    assert!(body.get("speed").is_none());
}

/// Thinking the provider hides comes sealed. It goes back where it was: Anthropic refuses a turn
/// with a block of thinking missing between two others.
#[tokio::test]
async fn sealed_thinking_is_read_and_goes_back_between_what_it_came_between() {
    let body = format!(
        "{}{}",
        "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"redacted_thinking\",\"data\":\"SEALED\"}}\n\n",
        DONE
    );
    let fake = Fake::start(vec![Reply::sse(&body, 4096)]).await;
    let provider =
        jian_llm::connect(ProviderKind::Anthropic, "key", Some(&fake.url), &http()).unwrap();
    let events = all_ok(drain(provider.stream(&turn()).await.unwrap()).await);
    assert_eq!(events[0], Event::RedactedThinking("SEALED".to_owned()));

    let mut request = turn();
    let sealed = Part::RedactedThinking("SEALED".to_owned());
    request.messages[3].parts.insert(1, sealed.clone());
    request.messages.push(Message {
        role: Role::Assistant,
        parts: vec![sealed],
    });
    let (body, _) = sent(ProviderKind::Anthropic, &request, DONE).await;
    let block = json!({ "type": "redacted_thinking", "data": "SEALED" });
    assert_eq!(body["messages"][3]["content"][1], block);
    // It takes no cache mark, and no other vendor is sent it.
    assert_eq!(body["messages"][7]["content"], json!([block]));
    for (kind, done) in [
        (ProviderKind::OpenAi, RESPONSES_DONE),
        (ProviderKind::OpenAiCompatible, CHAT_DONE),
    ] {
        let (body, _) = sent(kind, &request, done).await;
        assert!(!body.to_string().contains("SEALED"), "{body}");
    }
}
