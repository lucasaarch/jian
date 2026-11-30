//! Google's Gemini API (`streamGenerateContent`, server-sent events).

use std::collections::HashMap;

use futures_util::future::BoxFuture;
use jian_core::ModelInfo;
use serde_json::{Value, json};

use crate::decode::{Decoder, EventStream, count, parse, stream_failure};
use crate::deferral::{self, Form};
use crate::listing;
use crate::sse::SseEvent;
use crate::transport::{HttpConfig, Transport};
use crate::{Event, LlmError, Part, Provider, Request, Role, StopReason, ToolCall, Usage};

/// Where Gemini's API is.
pub const DEFAULT_BASE_URL: &str = "https://generativelanguage.googleapis.com";

/// Gemini's API, with an API key.
#[derive(Debug)]
pub struct Gemini {
    http: Transport,
    base_url: String,
}

impl Gemini {
    pub(crate) fn new(http: &HttpConfig, key: &str, base_url: String) -> Result<Self, LlmError> {
        Ok(Self {
            http: Transport::new(http, key)?,
            base_url,
        })
    }
}

impl Provider for Gemini {
    fn stream<'a>(&'a self, request: &'a Request) -> BoxFuture<'a, Result<EventStream, LlmError>> {
        Box::pin(async move {
            // The model id is the owner's text, and it is part of a path.
            if request.model.is_empty() || request.model.contains(['/', '?', '#', ':', ' ']) {
                return Err(LlmError::InvalidRequest(
                    "the model id is not valid".to_owned(),
                ));
            }
            let url = format!(
                "{}/v1beta/models/{}:streamGenerateContent?alt=sse",
                self.base_url, request.model
            );
            let headers = [("x-goog-api-key", self.http.key())];
            self.http
                .stream(&url, &headers, &body(request), GeminiDecoder::default())
                .await
        })
    }

    fn list_models(&self) -> BoxFuture<'_, Result<Vec<ModelInfo>, LlmError>> {
        Box::pin(async move {
            let headers = [("x-goog-api-key", self.http.key())];
            listing::gemini(&self.http, &self.base_url, &headers).await
        })
    }
}

fn body(request: &Request) -> Value {
    let params = &request.params;
    // Gemini answers a call by the tool's name, not an id: the names come from the calls.
    let names: HashMap<&str, &str> = request
        .messages
        .iter()
        .flat_map(|message| &message.parts)
        .filter_map(|part| match part {
            Part::ToolUse { id, name, .. } => Some((id.as_str(), name.as_str())),
            _ => None,
        })
        .collect();
    let signs = signs(&request.model);
    let mut config = json!({ "maxOutputTokens": params.max_tokens });
    if let Some(effort) = params.effort {
        config["thinkingConfig"] =
            json!({ "thinkingBudget": effort.budget(), "includeThoughts": true });
    }
    if let Some(temperature) = params.temperature {
        config["temperature"] = json!(temperature);
    }
    let mut body = json!({
        "contents": request
            .messages
            .iter()
            .map(|message| content(message, &names, signs))
            .filter(|content| !content["parts"].as_array().is_some_and(Vec::is_empty))
            .collect::<Vec<_>>(),
        "generationConfig": config,
    });
    let system: Vec<Value> = request
        .system
        .iter()
        .filter(|block| !block.text.is_empty())
        .map(|block| json!({ "text": block.text }))
        .collect();
    if !system.is_empty() {
        body["systemInstruction"] = json!({ "parts": system });
    }
    // `generateContent` has no way to add a tool inside the conversation.
    let tools = deferral::listed(request, Form::Narrow);
    if !tools.is_empty() {
        body["tools"] = json!([{
            "functionDeclarations": tools.iter().map(|(tool, _)| json!({
                "name": tool.name,
                "description": tool.description,
                "parameters": deferral::schema(tool),
            })).collect::<Vec<_>>(),
        }]);
    }
    body
}

/// What a thought signature is kept as, beside the thinking it came with: which part of the answer
/// it was on, as Gemini wants it back there.
#[derive(Clone, Copy, PartialEq, Eq)]
enum On {
    Call,
    Text,
}

impl On {
    /// The seal, which no other provider takes for its own.
    fn seal(self, signature: &str) -> String {
        let on = match self {
            Self::Call => "call",
            Self::Text => "text",
        };
        json!({ "type": "gemini", "on": on, "signature": signature }).to_string()
    }

    fn open(seal: &str) -> Option<(Self, String)> {
        let seal: Value = serde_json::from_str(seal).ok()?;
        if seal["type"] != "gemini" {
            return None;
        }
        let on = if seal["on"] == "call" {
            Self::Call
        } else {
            Self::Text
        };
        Some((on, seal["signature"].as_str()?.to_owned()))
    }
}

/// What Google takes in the place of a signature there is none of: a call it did not make (the
/// tools loaded in earlier turns), or one whose signature was not kept (a run that was parked).
const NO_SIGNATURE: &str = "skip_thought_signature_validator";

/// Whether the model checks its signatures and numbers its calls: Gemini 3 and newer refuse a
/// request in which the first call of one of the turn's steps has no signature.
fn signs(model: &str) -> bool {
    let version = model.strip_prefix("gemini-").unwrap_or_default();
    let major = version.split(['-', '.']).next().unwrap_or_default();
    major.parse::<u32>().is_ok_and(|major| major >= 3)
}

fn content(message: &crate::Message, names: &HashMap<&str, &str>, signs: bool) -> Value {
    let role = match message.role {
        Role::User => "user",
        Role::Assistant => "model",
    };
    let mut parts: Vec<Value> = Vec::new();
    let mut signature = None;
    let mut called = false;
    for part in &message.parts {
        match part {
            Part::Text(block) if block.text.is_empty() => {}
            Part::Text(block) => parts.push(json!({ "text": block.text })),
            Part::Image { media_type, data } => {
                parts.push(json!({ "inlineData": { "mimeType": media_type, "data": data } }));
            }
            Part::Thinking {
                signature: Some(seal),
                ..
            } => match On::open(seal) {
                Some((On::Call, text)) => signature = Some(text),
                Some((On::Text, text)) => {
                    parts.push(json!({ "text": "", "thoughtSignature": text }));
                }
                None => {}
            },
            Part::Thinking { .. } | Part::RedactedThinking(_) => {}
            Part::ToolUse { id, name, input } => {
                let mut call = json!({ "name": name, "args": input });
                if signs {
                    call["id"] = json!(id);
                }
                let mut value = json!({ "functionCall": call });
                // Of the calls of one step the first is signed and the others are not.
                let missing = (signs && !called).then(|| NO_SIGNATURE.to_owned());
                if let Some(text) = signature.take().or(missing) {
                    value["thoughtSignature"] = json!(text);
                }
                called = true;
                parts.push(value);
            }
            Part::ToolResult { id, text, is_error } => {
                let key = if *is_error { "error" } else { "output" };
                let mut answer = json!({
                    "name": names.get(id.as_str()).copied().unwrap_or("tool"),
                    "response": { key: text },
                });
                if signs {
                    answer["id"] = json!(id);
                }
                parts.push(json!({ "functionResponse": answer }));
            }
        }
    }
    json!({ "role": role, "parts": parts })
}

#[derive(Default)]
struct GeminiDecoder {
    usage: Usage,
    stop: Option<StopReason>,
    calls: u32,
    called: bool,
    /// What the ids made up in this answer begin with.
    prefix: Option<u32>,
}

impl GeminiDecoder {
    fn prefix(&mut self) -> u32 {
        *self
            .prefix
            .get_or_insert_with(|| getrandom::u32().unwrap_or_default())
    }

    fn closing(&mut self) -> Vec<Event> {
        let stop = match self.stop {
            Some(StopReason::EndTurn) | None if self.called => StopReason::ToolUse,
            Some(stop) => stop,
            None => StopReason::EndTurn,
        };
        vec![Event::Usage(self.usage), Event::Done(stop)]
    }
}

impl Decoder for GeminiDecoder {
    fn event(&mut self, event: &SseEvent) -> Result<Vec<Event>, LlmError> {
        let data = parse(event)?;
        if let Some(error) = data.get("error") {
            return Err(stream_failure(error["message"].as_str()));
        }
        let mut out = Vec::new();
        if let Some(usage) = data.get("usageMetadata") {
            let cached = count(usage, "cachedContentTokenCount");
            self.usage = Usage {
                input_tokens: count(usage, "promptTokenCount").saturating_sub(cached),
                // Thinking is billed as output and reported apart.
                output_tokens: count(usage, "candidatesTokenCount")
                    + count(usage, "thoughtsTokenCount"),
                cache_read_tokens: cached,
                cache_write_tokens: 0,
                cache_write_hour_tokens: 0,
            };
        }
        let Some(candidate) = data["candidates"].get(0) else {
            if data.pointer("/promptFeedback/blockReason").is_some() {
                self.stop = Some(StopReason::Refusal);
            }
            return Ok(out);
        };
        for part in candidate
            .pointer("/content/parts")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if let Some(call) = part.get("functionCall") {
                self.calls += 1;
                self.called = true;
                if let Some(text) = part["thoughtSignature"].as_str() {
                    out.push(Event::ThinkingSignature(On::Call.seal(text)));
                }
                out.push(Event::ToolCall(ToolCall {
                    // Before Gemini 3 there is none, and one is made up that no other answer of
                    // the conversation has: what a call loaded or started is known by its id.
                    id: match call["id"].as_str() {
                        Some(id) if !id.is_empty() => id.to_owned(),
                        _ => format!("call_{:08x}_{}", self.prefix(), self.calls),
                    },
                    name: call["name"].as_str().unwrap_or_default().to_owned(),
                    input: call.get("args").cloned().unwrap_or_else(|| json!({})),
                }));
            } else {
                let text = part["text"].as_str().unwrap_or_default();
                if part["thought"] == true {
                    if !text.is_empty() {
                        out.push(Event::Thinking(text.to_owned()));
                    }
                    continue;
                }
                if !text.is_empty() {
                    out.push(Event::Text(text.to_owned()));
                }
                // It may come on a part of its own, with no text.
                if let Some(text) = part["thoughtSignature"].as_str() {
                    out.push(Event::ThinkingSignature(On::Text.seal(text)));
                }
            }
        }
        if let Some(reason) = candidate["finishReason"].as_str() {
            self.stop = Some(match reason {
                "STOP" => StopReason::EndTurn,
                "MAX_TOKENS" => StopReason::MaxTokens,
                "SAFETY" | "RECITATION" | "BLOCKLIST" | "PROHIBITED_CONTENT" | "SPII" => {
                    StopReason::Refusal
                }
                _ => StopReason::Other,
            });
        }
        Ok(out)
    }

    fn end(&mut self) -> Result<Vec<Event>, LlmError> {
        // Gemini sends no closing event: a finish reason on the last chunk is the whole signal.
        if self.stop.is_some() {
            Ok(self.closing())
        } else {
            Err(crate::decode::cut_short())
        }
    }
}
