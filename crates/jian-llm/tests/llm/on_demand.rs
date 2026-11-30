//! Tools that reach the model only once loaded, as each provider is told of them, and the cache
//! marks of the models behind OpenRouter. Against a fake; no provider is called.

use jian_core::{AccountMode, ProviderKind};
use jian_llm::{
    Cache, CacheHold, EXAMPLES, Load, Message, OnDemand, Part, Request, Role, TextBlock, ToolSpec,
};
use serde_json::{Value, json};

use crate::support::{Fake, Reply, ask, drain, http};

fn spec(name: &str) -> ToolSpec {
    ToolSpec {
        name: name.to_owned(),
        description: format!("Does {name}."),
        input_schema: json!({
            "type": "object",
            "properties": { "id": { "type": "string" } },
            EXAMPLES: [{ "id": "ENG-12" }],
        }),
        cache: false,
    }
}

fn said(role: Role, part: Part) -> Message {
    Message {
        role,
        parts: vec![part],
    }
}

fn call(id: &str, name: &str) -> Message {
    said(
        Role::Assistant,
        Part::ToolUse {
            id: id.to_owned(),
            name: name.to_owned(),
            input: json!({}),
        },
    )
}

fn answer(id: &str, text: &str) -> Message {
    said(
        Role::User,
        Part::ToolResult {
            id: id.to_owned(),
            text: text.to_owned(),
            is_error: false,
        },
    )
}

/// A turn that looked for tools twice: `loads` of its two loads happened.
fn turn(model: &str, loads: usize) -> Request {
    let mut request = ask();
    model.clone_into(&mut request.model);
    request.system = vec![TextBlock::new("Who."), TextBlock::cached("How.")];
    request.tools = ["zeta", "find_tools", "alpha", "beta"].map(spec).into();
    request.messages = vec![Message::user("close ENG-12")];
    let all = [("c1", "beta"), ("c2", "zeta")];
    for (id, name) in &all[..loads] {
        request.messages.push(call(id, "find_tools"));
        request
            .messages
            .push(answer(id, &format!("Loaded: {name}.")));
    }
    request.params.on_demand = OnDemand {
        deferred: vec!["zeta".to_owned(), "alpha".to_owned(), "beta".to_owned()],
        loads: all[..loads]
            .iter()
            .map(|(id, name)| Load {
                call: (*id).to_owned(),
                tools: vec![(*name).to_owned()],
            })
            .collect(),
    };
    request
}

const CLAUDE_DONE: &str = "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n";
const GPT_DONE: &str = "data: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}}\n\n";
const CHAT_DONE: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
const GEMINI_DONE: &str = "data: {\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"hi\"}]},\"finishReason\":\"STOP\"}]}\n\n";

struct Sent {
    body: Value,
    beta: Option<String>,
    session: Option<String>,
}

async fn sent_by(kind: ProviderKind, mode: AccountMode, request: &Request) -> Sent {
    let done = match kind {
        ProviderKind::Anthropic => CLAUDE_DONE,
        ProviderKind::OpenAi => GPT_DONE,
        ProviderKind::Google => GEMINI_DONE,
        _ => CHAT_DONE,
    };
    let fake = Fake::start(vec![Reply::sse(done, 4096)]).await;
    let provider =
        jian_llm::connect_account(kind, mode, "key", Some(&fake.url), None, &http()).unwrap();
    drain(provider.stream(request).await.unwrap()).await;
    let mut seen = None;
    fake.seen(0, |call| {
        let header = |name: &str| {
            let value = call.headers.get(name)?;
            Some(value.to_str().unwrap().to_owned())
        };
        seen = Some(Sent {
            body: call.body.clone(),
            beta: header("anthropic-beta"),
            session: header("x-session-id"),
        });
    });
    seen.unwrap()
}

async fn sent(kind: ProviderKind, request: &Request) -> Value {
    sent_by(kind, AccountMode::Api, request).await.body
}

fn names(tools: &Value) -> Vec<&str> {
    let tools = tools.as_array().unwrap();
    tools
        .iter()
        .map(|tool| {
            let inner = tool.get("function").unwrap_or(tool);
            inner["name"].as_str().unwrap()
        })
        .collect()
}

#[tokio::test]
async fn claude_is_sent_every_tool_and_a_load_is_a_reference_where_it_happened() {
    for mode in [AccountMode::Api, AccountMode::Subscription] {
        let sent = sent_by(ProviderKind::Anthropic, mode, &turn("claude-opus-5-5", 1)).await;
        let body = sent.body;
        assert_eq!(
            names(&body["tools"]),
            ["find_tools", "zeta", "alpha", "beta"]
        );
        assert!(body["tools"][0].get("defer_loading").is_none());
        for hidden in &body["tools"].as_array().unwrap()[1..] {
            assert_eq!(hidden["defer_loading"], true);
        }
        let result = &body["messages"][2]["content"][0];
        assert_eq!(result["tool_use_id"], "c1");
        // Nothing beside the references: Anthropic refuses a result that mixes them with text.
        assert_eq!(
            result["content"],
            json!([{ "type": "tool_reference", "tool_name": "beta" }])
        );
        // No beta it does not already send.
        let beta = match mode {
            AccountMode::Subscription => Some("claude-code-20250219,oauth-2025-04-20".to_owned()),
            AccountMode::Api => None,
        };
        assert_eq!(sent.beta, beta);
    }
}

#[tokio::test]
async fn a_load_leaves_everything_claude_was_sent_before_it_as_it_was() {
    let before = sent(ProviderKind::Anthropic, &turn("claude-sonnet-5-5", 1)).await;
    let after = sent(ProviderKind::Anthropic, &turn("claude-sonnet-5-5", 2)).await;
    assert_eq!(before["tools"], after["tools"]);
    assert_eq!(before["system"], after["system"]);
    for at in 0..before["messages"].as_array().unwrap().len() {
        assert_eq!(before["messages"][at], after["messages"][at]);
    }
}

#[tokio::test]
async fn a_deferred_tool_never_carries_a_mark_nor_takes_one_of_the_four() {
    let mut request = turn("claude-opus-5-5", 1);
    request.params.cache = Some(Cache {
        hold: CacheHold::Hour,
        key: "t".to_owned(),
    });
    for tool in &mut request.tools {
        tool.cache = true;
    }
    let body = sent(ProviderKind::Anthropic, &request).await;
    let tools = body["tools"].as_array().unwrap();
    assert!(tools[0].get("cache_control").is_some());
    assert!(
        tools[1..]
            .iter()
            .all(|tool| tool.get("cache_control").is_none())
    );
    let text = body.to_string();
    assert_eq!(text.matches("cache_control").count(), 4);
    // The newest message is one of them, references and all.
    assert!(
        body["messages"][2]["content"][0]
            .get("cache_control")
            .is_some()
    );
}

#[tokio::test]
async fn a_load_of_a_tool_the_run_does_not_have_or_does_not_hide_is_plain_text() {
    for gone in ["nowhere", "find_tools"] {
        let mut request = turn("claude-opus-5-5", 1);
        request.params.on_demand.loads[0].tools = vec![gone.to_owned()];
        let body = sent(ProviderKind::Anthropic, &request).await;
        assert_eq!(
            body["messages"][2]["content"][0]["content"],
            "Loaded: beta."
        );
    }
}

#[tokio::test]
async fn everyone_else_is_sent_what_is_loaded_in_the_order_it_was() {
    let mut refused = turn("claude-opus-5-5", 2);
    refused.params.plain = true;
    for (kind, request) in [
        (ProviderKind::Anthropic, turn("claude-opus-4-1", 2)),
        (ProviderKind::Anthropic, turn("a-proxys-alias", 2)),
        (ProviderKind::Anthropic, refused),
        // A server that is not OpenAI's may drop an item it does not know.
        (ProviderKind::OpenAi, turn("gpt-6-sol", 2)),
        (ProviderKind::Xai, turn("grok-4.7", 2)),
        (
            ProviderKind::OpenRouter,
            turn("anthropic/claude-opus-5.5", 2),
        ),
        (ProviderKind::Groq, turn("openai/gpt-oss-120b", 2)),
        (ProviderKind::Ollama, turn("qwen3", 2)),
    ] {
        let body = sent(kind, &request).await;
        let tools = &body["tools"];
        assert_eq!(names(tools), ["find_tools", "beta", "zeta"], "{kind:?}");
        let text = body.to_string();
        for key in [
            "defer_loading",
            "tool_reference",
            "additional_tools",
            EXAMPLES,
        ] {
            assert!(!text.contains(key), "{kind:?} was sent {key}");
        }
        assert!(text.contains("Loaded: beta."));
    }
    let body = sent(ProviderKind::Google, &turn("gemini-2.5-pro", 2)).await;
    let tools = &body["tools"][0]["functionDeclarations"];
    assert_eq!(names(tools), ["find_tools", "beta", "zeta"]);
    assert!(!body.to_string().contains(EXAMPLES));
}

#[tokio::test]
async fn a_load_whose_call_is_not_in_the_messages_any_more_loads_nothing() {
    let mut request = turn("grok-4.7", 2);
    request.messages.truncate(1);
    let body = sent(ProviderKind::Xai, &request).await;
    assert_eq!(names(&body["tools"]), ["find_tools"]);
}

#[tokio::test]
async fn without_tools_to_hide_the_list_is_the_one_given() {
    let mut request = turn("claude-opus-5-5", 0);
    request.params.on_demand = OnDemand::default();
    for kind in [
        ProviderKind::Anthropic,
        ProviderKind::OpenAi,
        ProviderKind::Xai,
    ] {
        let body = sent(kind, &request).await;
        assert_eq!(
            names(&body["tools"]),
            ["zeta", "find_tools", "alpha", "beta"]
        );
        assert!(!body.to_string().contains("defer_loading"));
    }
    // All of them hidden is refused by Anthropic.
    request.params.on_demand.deferred = request.tools.iter().map(|t| t.name.clone()).collect();
    let body = sent(ProviderKind::Anthropic, &request).await;
    assert!(body.get("tools").is_none());
}

#[tokio::test]
async fn only_the_claudes_that_take_them_are_shown_a_tools_examples() {
    let shown = json!([{ "id": "ENG-12" }]);
    let body = sent(
        ProviderKind::Anthropic,
        &turn("claude-haiku-4-5-20251001", 0),
    )
    .await;
    for tool in body["tools"].as_array().unwrap() {
        assert_eq!(tool["input_examples"], shown);
        assert!(tool["input_schema"].get(EXAMPLES).is_none());
    }
    let mut refused = turn("claude-opus-5-5", 0);
    refused.params.plain = true;
    for request in [refused, turn("claude-opus-4-1", 0)] {
        let body = sent(ProviderKind::Anthropic, &request).await;
        assert!(!body.to_string().contains("xamples"));
    }
}

/// GPT-6.2 reads `instructions` after the conversation, past where it caches.
#[tokio::test]
async fn the_newest_gpts_are_given_the_prompt_at_the_start_and_the_others_as_before() {
    for (model, leads) in [
        ("gpt-6.2-sol", true),
        ("gpt-6.2", true),
        ("gpt-7", true),
        ("gpt-6.1-sol", false),
        ("gpt-5.6-terra", false),
        ("gpt-4o", false),
        ("o9", false),
    ] {
        let request = turn(model, 0);
        let body = sent(ProviderKind::OpenAi, &request).await;
        if leads {
            assert!(body.get("instructions").is_none(), "{model}");
            assert_eq!(
                body["input"][0],
                json!({
                    "role": "developer",
                    "content": [{ "type": "input_text", "text": "Who.\n\nHow." }],
                })
            );
            assert_eq!(body["input"][1]["role"], "user");
        } else {
            assert_eq!(body["instructions"], "Who.\n\nHow.", "{model}");
            assert_eq!(body["input"][0]["role"], "user");
        }
    }
    let mut silent = turn("gpt-6.2-sol", 0);
    silent.system.clear();
    let body = sent(ProviderKind::OpenAi, &silent).await;
    assert_eq!(body["input"][0]["role"], "user");
}

fn held(model: &str, hold: CacheHold) -> Request {
    let mut request = turn(model, 1);
    request.messages[0] = said(Role::User, Part::Text(TextBlock::cached("an old question")));
    request.params.cache = Some(Cache {
        hold,
        key: "thread-1".to_owned(),
    });
    request
}

#[tokio::test]
async fn claude_through_openrouter_is_marked_as_claude_is() {
    let (hour, five) = (
        json!({ "type": "ephemeral", "ttl": "1h" }),
        json!({ "type": "ephemeral" }),
    );
    let request = held("anthropic/claude-sonnet-5.5", CacheHold::Hour);
    let sent = sent_by(ProviderKind::OpenRouter, AccountMode::Api, &request).await;
    let body = sent.body;
    assert_eq!(
        body["messages"],
        json!([
            { "role": "system", "content": [
                { "type": "text", "text": "Who." },
                { "type": "text", "text": "How.", "cache_control": hour },
            ]},
            { "role": "user", "content": [
                { "type": "text", "text": "an old question", "cache_control": hour },
            ]},
            { "role": "assistant", "content": null, "tool_calls": [
                { "id": "c1", "type": "function",
                  "function": { "name": "find_tools", "arguments": "{}" } },
            ]},
            { "role": "tool", "tool_call_id": "c1", "content": [
                { "type": "text", "text": "Loaded: beta.", "cache_control": five },
            ]},
        ])
    );
    assert_eq!(sent.session.as_deref(), Some("thread-1"));

    let request = held("~anthropic/claude-sonnet-latest", CacheHold::FiveMinutes);
    let body = self::sent(ProviderKind::OpenRouter, &request).await;
    assert!(!body.to_string().contains("1h"));
    assert!(body.to_string().contains("cache_control"));
}

#[tokio::test]
async fn only_the_models_that_cache_what_is_marked_are_marked_and_only_on_openrouter() {
    let request = held("qwen/qwen3-coder-plus", CacheHold::Hour);
    let body = sent(ProviderKind::OpenRouter, &request).await;
    // Alibaba holds for five minutes.
    assert!(body.to_string().contains("cache_control") && !body.to_string().contains("1h"));
    for (kind, model) in [
        (ProviderKind::OpenRouter, "openai/gpt-6-sol"),
        (ProviderKind::OpenRouter, "google/gemini-3.8-flash"),
        (ProviderKind::OpenRouter, "qwen/qwen3.5-plus-02-15"),
        (
            ProviderKind::OpenAiCompatible,
            "anthropic/claude-sonnet-5.5",
        ),
        (ProviderKind::Groq, "anthropic/claude-sonnet-5.5"),
    ] {
        let body = sent(kind, &held(model, CacheHold::Hour)).await;
        assert!(!body.to_string().contains("cache_control"), "{model}");
        assert_eq!(body["messages"][0]["content"], "Who.\n\nHow.");
    }
    let mut once = held("anthropic/claude-sonnet-5.5", CacheHold::Hour);
    once.params.cache = None;
    let body = sent(ProviderKind::OpenRouter, &once).await;
    assert!(!body.to_string().contains("cache_control"));
}

#[tokio::test]
async fn no_request_through_openrouter_has_more_than_four_marks() {
    let mut request = held("anthropic/claude-opus-5.5", CacheHold::Hour);
    let marked = || said(Role::User, Part::Text(TextBlock::cached("more")));
    request
        .messages
        .splice(1..1, [marked(), marked(), marked()]);
    let body = sent(ProviderKind::OpenRouter, &request).await;
    assert_eq!(body.to_string().matches("cache_control").count(), 4);
}
