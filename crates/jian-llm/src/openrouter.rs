//! What OpenRouter takes over plain Chat Completions: the cache marks of the models behind it
//! that cache only what is marked.

use serde_json::{Value, json};

use crate::{CacheHold, Part, Request};

/// Anthropic takes this many marks in one request; OpenRouter passes the same limit on.
const MAX_MARKS: usize = 4;

/// The Qwen and `DeepSeek` models Alibaba caches only where marked.
const MARKED: [&str; 6] = [
    "deepseek/deepseek-v3.2",
    "qwen/qwen3-max",
    "qwen/qwen-plus",
    "qwen/qwen3.6-plus",
    "qwen/qwen3-coder-plus",
    "qwen/qwen3-coder-flash",
];

/// Whether the model behind this id caches nothing that is not marked. OpenAI, Gemini, Grok and
/// the others cache on their own.
fn needs_marks(model: &str) -> Option<bool> {
    let bare = model.trim_start_matches('~');
    let bare = bare.split(':').next().unwrap_or(bare);
    if bare.starts_with("anthropic/claude") {
        return Some(true);
    }
    MARKED.contains(&bare).then_some(false)
}

/// The mark of what is kept between turns, `None` for a request that is to have no marks.
pub(crate) fn held(request: &Request) -> Option<Value> {
    let claude = needs_marks(&request.model)?;
    let hold = request.params.cache.as_ref()?.hold;
    // Only Claude holds for an hour; Alibaba holds for five minutes whatever it is told.
    Some(if claude && hold == CacheHold::Hour {
        json!({ "type": "ephemeral", "ttl": "1h" })
    } else {
        brief()
    })
}

fn brief() -> Value {
    json!({ "type": "ephemeral" })
}

/// Marks the end of the instructions and the newest messages of `messages`, where the texts the
/// caller marked carry their mark already, as `crate::anthropic` does for Claude itself.
pub(crate) fn mark(messages: &mut [Value], request: &Request, held: &Value) {
    let texts = request.messages.iter().flat_map(|message| &message.parts);
    let marked = texts
        .filter(|part| matches!(part, Part::Text(block) if block.cache))
        .count();
    let mut left = MAX_MARKS.saturating_sub(marked);
    if left > 0
        && request.system.iter().any(|block| block.cache)
        && let Some(first) = messages.first_mut()
        && first["role"] == "system"
    {
        split_system(first, request, held);
        left -= 1;
    }
    // The newest message, and the newest before the model last spoke: each step of a run reads
    // what the step before it wrote. For five minutes: only the run's own steps read them.
    let newest = messages.len().checked_sub(1);
    let before = messages
        .iter()
        .rposition(|message| message["role"] == "assistant")
        .and_then(|spoke| spoke.checked_sub(1));
    for at in [newest, before].into_iter().flatten() {
        if left > 0 && mark_last(&mut messages[at], &brief()) {
            left -= 1;
        }
    }
}

/// The instructions as blocks, the last the caller marked carrying the mark.
fn split_system(message: &mut Value, request: &Request, mark: &Value) {
    let last = request.system.iter().rposition(|block| block.cache);
    let blocks = request.system.iter().enumerate();
    message["content"] = blocks
        .filter(|(_, block)| !block.text.is_empty())
        .map(|(at, block)| {
            let mut value = json!({ "type": "text", "text": block.text });
            if Some(at) == last {
                value["cache_control"] = mark.clone();
            }
            value
        })
        .collect();
}

/// Marks the last block of a message. `false` when there is none to mark or it has a mark.
fn mark_last(message: &mut Value, mark: &Value) -> bool {
    if let Value::String(text) = &message["content"] {
        if text.is_empty() || message["role"] == "system" {
            return false;
        }
        message["content"] = json!([{ "type": "text", "text": text }]);
    }
    let Some(block) = message["content"]
        .as_array_mut()
        .and_then(|all| all.last_mut())
    else {
        return false;
    };
    if block["type"] != "text" || block.get("cache_control").is_some() {
        return false;
    }
    block["cache_control"] = mark.clone();
    true
}
