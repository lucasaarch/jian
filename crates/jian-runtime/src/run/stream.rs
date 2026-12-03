//! One model call: its stream, told to whoever listens, and what it came to.

use std::borrow::Cow;
use std::time::Duration;

use futures_util::StreamExt;
use jian_llm::{EXAMPLES, Event, LlmError, Part, Request, StopReason, TextBlock, ToolCall};
use jian_store::{Run, StoreError, TokenCounts};
use tokio::time::{Instant, sleep, timeout_at};

use super::{Activity, RunEvent, Runner};

/// Text deltas are held back until this many bytes or [`FLUSH_AFTER`], so a stream of one-token
/// deltas does not become a flood of events.
const FLUSH_BYTES: usize = 200;
const FLUSH_AFTER: Duration = Duration::from_millis(50);

/// How many times an answer that broke half way is asked for again: each was paid for.
const MAX_BROKEN: u32 = 2;
/// The longest wait between two calls, in first waits.
const MAX_WAITS: u32 = 60;

/// What asking the model came to, however many calls it took.
pub(super) struct Asked {
    /// What the last call said.
    pub(super) out: StepOut,
    /// The tokens of every call.
    pub(super) spent: u64,
    /// Why the run cannot go on, in words for a person.
    pub(super) failed: Option<String>,
    /// It cannot because the request does not fit the model.
    pub(super) too_long: bool,
    /// The provider refused the forms only its newest models take, and answered without them.
    pub(super) plain: bool,
    /// The provider would not answer faster, and answered at the usual speed.
    pub(super) slow: bool,
}

pub(super) struct StepOut {
    pub(super) text: String,
    pub(super) calls: Vec<ToolCall>,
    pub(super) usage: TokenCounts,
    /// How many of the tokens written to the cache are kept there for an hour.
    pub(super) hour: u64,
    /// What the model wrote, in the order it wrote it: what it thought goes back to it unchanged,
    /// before the call it led to.
    pub(super) parts: Vec<Part>,
    pub(super) stop: StopReason,
}

impl Runner<'_> {
    /// Asks the model, and asks again when it could not answer: a provider that is down for some
    /// minutes does not cost the run what it had done. No tool has run yet, so asking again
    /// repeats nothing, and the request is the same, so what was cached of it is read again.
    /// Every call is counted, as each was paid for. `what` is what the usage is counted as.
    ///
    /// Tools on demand and tool examples are written in forms a provider may not take: before the
    /// run is given up on for what one refuses, it is asked once more without them. Whatever that
    /// comes to, what is told is the first refusal.
    ///
    /// A fast answer has limits of its own, and some plans have none of it: one that is refused is
    /// asked for at the usual speed at once, rather than waited for.
    pub(super) async fn ask(
        &self,
        run: &Run,
        request: &Request,
        aloud: bool,
        what: &str,
    ) -> Result<Asked, StoreError> {
        let began = Instant::now();
        let (mut tries, mut broken) = (0, 0);
        let (mut slow, mut waited) = (false, false);
        let mut spent = 0;
        let mut request = Cow::Borrowed(request);
        let mut refused: Option<LlmError> = None;
        loop {
            let (out, error, started) = self.stream(&request, aloud).await;
            spent += self.record(run, &out, what).await?;
            if waited && (error.is_none() || started) {
                waited = false;
                self.told(Activity::Answering).await;
            }
            let Some(error) = error else {
                // The model's share of a step, for the remote screenshot measurements.
                let model_ms = began.elapsed().as_millis();
                tracing::debug!(run = %run.id, what, model_ms, "the model answered");
                return Ok(Asked {
                    out,
                    spent,
                    failed: None,
                    too_long: false,
                    plain: refused.is_some(),
                    slow,
                });
            };
            if request.params.fast && !started && refuses_the_speed(&error) {
                tracing::info!(%error, "a fast answer was refused; asking at the usual speed");
                slow = true;
                request.to_mut().params.fast = false;
                self.told(Activity::StandardSpeed).await;
                continue;
            }
            let wait = if started {
                broken += 1;
                let again = error.is_temporary() || matches!(error, LlmError::Stream(_));
                (again && broken <= MAX_BROKEN).then_some(self.config.retry_wait)
            } else {
                tries += 1;
                self.wait_after(&error, tries)
            };
            let wait = wait.filter(|wait| began.elapsed() + *wait <= self.config.retry_for);
            let reworded = wait.is_none() && self.refuses_the_form(&request, &error, &out);
            let over = if wait.is_some() || reworded {
                self.over_quota().await?
            } else {
                None
            };
            if reworded && over.is_none() {
                tracing::warn!(%error, "a request was refused; asking again without the newest forms");
                refused = Some(error);
                request.to_mut().params.plain = true;
                continue;
            }
            let Some(wait) = wait.filter(|_| over.is_none()) else {
                let too_long = error == LlmError::ContextTooLong;
                let why = refused.unwrap_or(error);
                return Ok(Asked {
                    out,
                    spent,
                    failed: Some(over.unwrap_or_else(|| why.to_string())),
                    too_long,
                    plain: false,
                    slow,
                });
            };
            tracing::info!(%error, ?wait, "a model call failed; the run waits to ask again");
            if aloud && !out.text.is_empty() {
                self.events.emit(RunEvent::Restarted).await;
            }
            waited = true;
            self.told(Activity::Retrying).await;
            sleep(wait).await;
        }
    }

    async fn told(&self, activity: Activity) {
        self.events.emit(RunEvent::Activity(activity)).await;
    }

    /// How long to wait after a call the provider did not take, `tries` in a row; `None` when
    /// asking again cannot help. Never sooner than the provider asks.
    fn wait_after(&self, error: &LlmError, tries: u32) -> Option<Duration> {
        let first = self.config.retry_wait;
        let wait = first
            .saturating_mul(2_u32.saturating_pow(tries - 1))
            .min(first.saturating_mul(MAX_WAITS));
        match error {
            LlmError::RateLimited { retry_after } => {
                Some(wait.max(retry_after.unwrap_or_default()))
            }
            LlmError::CircuitOpen { retry_after } => Some(wait.max(*retry_after)),
            error => error.is_temporary().then_some(wait),
        }
    }

    /// One call: what was read, why it failed if it did, and whether it had begun to answer.
    async fn stream(&self, request: &Request, aloud: bool) -> (StepOut, Option<LlmError>, bool) {
        let mut out = StepOut {
            text: String::new(),
            calls: Vec::new(),
            usage: TokenCounts::default(),
            hour: 0,
            parts: Vec::new(),
            stop: StopReason::Other,
        };
        let mut stream = match self.model.provider.stream(request).await {
            Ok(stream) => stream,
            Err(error) => return (out, Some(error), false),
        };
        let mut failed = None;
        let mut held = String::new();
        let mut flush_at = Instant::now();
        loop {
            // What is held is told when its time comes, even when nothing more is said: a long
            // tool argument comes whole, after the text before it.
            let next = if held.is_empty() {
                stream.next().await
            } else if let Ok(next) = timeout_at(flush_at, stream.next()).await {
                next
            } else {
                self.tell(&mut held, aloud).await;
                continue;
            };
            let Some(event) = next else { break };
            if !matches!(event, Ok(Event::Text(_))) {
                self.tell(&mut held, aloud).await;
            }
            match event {
                Ok(Event::Text(delta)) => {
                    out.text.push_str(&delta);
                    if held.is_empty() {
                        flush_at = Instant::now() + FLUSH_AFTER;
                    }
                    held.push_str(&delta);
                    match out.parts.last_mut() {
                        Some(Part::Text(block)) => block.text.push_str(&delta),
                        _ => out.parts.push(Part::Text(TextBlock::new(delta))),
                    }
                    if held.len() >= FLUSH_BYTES {
                        self.tell(&mut held, aloud).await;
                    }
                }
                Ok(Event::ToolCall(call)) => {
                    out.parts.push(Part::ToolUse {
                        id: call.id.clone(),
                        name: call.name.clone(),
                        input: call.input.clone(),
                    });
                    out.calls.push(call);
                }
                Ok(Event::Usage(usage)) => {
                    out.hour = usage.cache_write_hour_tokens;
                    out.usage = TokenCounts {
                        input: usage.input_tokens,
                        output: usage.output_tokens,
                        cache_read: usage.cache_read_tokens,
                        cache_write: usage.cache_write_tokens,
                    };
                }
                // A block of thinking is what came since the last signature.
                Ok(Event::Thinking(delta)) => match out.parts.last_mut() {
                    Some(Part::Thinking {
                        text,
                        signature: None,
                    }) => text.push_str(&delta),
                    _ => out.parts.push(Part::Thinking {
                        text: delta,
                        signature: None,
                    }),
                },
                Ok(Event::ThinkingSignature(sign)) => match out.parts.last_mut() {
                    Some(Part::Thinking { signature, .. }) if signature.is_none() => {
                        *signature = Some(sign);
                    }
                    _ => out.parts.push(Part::Thinking {
                        text: String::new(),
                        signature: Some(sign),
                    }),
                },
                Ok(Event::RedactedThinking(data)) => out.parts.push(Part::RedactedThinking(data)),
                Ok(Event::Done(reason)) => {
                    out.stop = reason;
                    break;
                }
                Err(error) => {
                    failed = Some(error);
                    break;
                }
            }
        }
        self.tell(&mut held, aloud).await;
        (out, failed, true)
    }

    /// Tells what is held back, if anything is.
    async fn tell(&self, held: &mut String, aloud: bool) {
        let text = std::mem::take(held);
        if aloud && !text.is_empty() {
            self.events.emit(RunEvent::Text(text)).await;
        }
    }

    /// Whether what the provider refused may be a form only its newest models take. Nothing was
    /// answered, so asking in another one repeats nothing.
    fn refuses_the_form(&self, request: &Request, error: &LlmError, out: &StepOut) -> bool {
        let loads = !request.params.on_demand.deferred.is_empty();
        let mut tools = request.tools.iter();
        let shows = tools.any(|tool| tool.input_schema.get(EXAMPLES).is_some());
        // The others are sent the same either way.
        let quirks = jian_llm::capabilities(self.model.kind).stream_quirks;
        let newest =
            (quirks.refuses_on_demand_tools && loads) || (quirks.refuses_tool_examples && shows);
        let refusal = matches!(error, LlmError::InvalidRequest(_) | LlmError::Stream(_));
        newest && refusal && !request.params.plain && out.parts.is_empty()
    }
}

/// Whether the provider may have refused a call for the speed it was asked at. The usual speed is
/// then worth asking for; where that was not why, the same refusal comes back.
fn refuses_the_speed(error: &LlmError) -> bool {
    matches!(
        error,
        LlmError::RateLimited { .. }
            | LlmError::Overloaded
            | LlmError::SubscriptionLimit { .. }
            | LlmError::InvalidRequest(_)
            | LlmError::Auth
    )
}
