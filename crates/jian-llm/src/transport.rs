//! The one HTTP client of every provider: timeouts, and retry before the first byte.

use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use reqwest::header::{HeaderMap, RETRY_AFTER};
use serde_json::Value;
use zeroize::Zeroizing;

use crate::LlmError;
use crate::classify::{reason, refusal, retry_after, scrub};
use crate::connections::Connections;
use crate::decode::{Decoder, EventStream, event_stream};

/// The most of an error body that is read; the rest is not a message.
const MAX_ERROR_BODY: usize = 64 * 1024;

/// How long to wait for what, and how many times to try again.
#[derive(Clone, Debug)]
pub struct HttpConfig {
    /// The connections the calls go out on: a copy of the config shares them.
    pub connections: Connections,
    /// To open the connection (DNS, TCP, TLS).
    pub connect_timeout: Duration,
    /// From sending a streaming request to the provider's answer headers. Some providers answer
    /// only once the model has thought, which takes minutes, so a short limit here throws away
    /// thinking that was paid for.
    pub first_byte_timeout: Duration,
    /// The longest the stream may say nothing once it runs. Not every provider pings while the
    /// model thinks, so this is longer than a thought.
    pub idle_timeout: Duration,
    /// For what no model thinks about: a list of models, a sign-in, the body of a refusal.
    pub json_timeout: Duration,
    /// How many times a temporary failure before the first byte is tried again.
    pub max_retries: u32,
    /// The wait before the first retry; it doubles each time.
    pub backoff_base: Duration,
    /// The longest a backoff may grow to.
    pub backoff_max: Duration,
    /// A `Retry-After` longer than this is not waited for: the error goes to the caller, who
    /// knows what else it can do with the time.
    pub max_retry_after: Duration,
}

impl Default for HttpConfig {
    fn default() -> Self {
        Self {
            connections: Connections::default(),
            connect_timeout: Duration::from_secs(10),
            first_byte_timeout: Duration::from_mins(5),
            idle_timeout: Duration::from_mins(5),
            json_timeout: Duration::from_mins(1),
            max_retries: 3,
            backoff_base: Duration::from_millis(500),
            backoff_max: Duration::from_secs(20),
            max_retry_after: Duration::from_secs(60),
        }
    }
}

/// Reads every answer's status and headers before anyone else does: a provider that says more in
/// them than the status does (a subscription's usage windows) is heard here, once, for all calls.
pub(crate) trait Inspect: Send + Sync {
    /// Sees an answer. An error returned for a refusal replaces what its status alone would mean.
    fn inspect(&self, status: u16, headers: &HeaderMap) -> Option<LlmError>;
}

/// The one HTTP client every call of this crate is made with, sign-in requests included.
pub(crate) fn client(config: &HttpConfig) -> Result<reqwest::Client, LlmError> {
    config.connections.client(config.connect_timeout)
}

/// A client bound to one account's key.
pub(crate) struct Transport {
    client: reqwest::Client,
    config: HttpConfig,
    key: Zeroizing<String>,
    inspector: Option<Arc<dyn Inspect>>,
}

impl fmt::Debug for Transport {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("Transport").finish_non_exhaustive()
    }
}

impl Transport {
    pub(crate) fn new(config: &HttpConfig, key: &str) -> Result<Self, LlmError> {
        Ok(Self {
            client: client(config)?,
            config: config.clone(),
            key: Zeroizing::new(key.to_owned()),
            inspector: None,
        })
    }

    /// Has every answer pass through `inspector` first.
    pub(crate) fn inspected_by(mut self, inspector: Arc<dyn Inspect>) -> Self {
        self.inspector = Some(inspector);
        self
    }

    /// The account's key, for the header the provider wants it in.
    pub(crate) fn key(&self) -> &str {
        &self.key
    }

    /// Sends `body` and returns the stream of the answer. Dropping the returned stream (or the
    /// future, while it still connects) closes the connection, which is how a caller cancels.
    pub(crate) async fn stream(
        &self,
        url: &str,
        headers: &[(&str, &str)],
        body: &Value,
        decoder: impl Decoder,
    ) -> Result<EventStream, LlmError> {
        let bytes = serde_json::to_vec(body)
            .map_err(|_| LlmError::InvalidRequest("the request cannot be written".to_owned()))?;
        let response = self
            .open(url, headers, Some(&bytes), self.config.max_retries)
            .await?;
        Ok(event_stream(response, decoder, self.config.idle_timeout))
    }

    /// The same, asked once: what a caller has another way to ask for is not waited for here.
    pub(crate) async fn stream_once(
        &self,
        url: &str,
        headers: &[(&str, &str)],
        body: &Value,
        decoder: impl Decoder,
    ) -> Result<EventStream, LlmError> {
        let bytes = serde_json::to_vec(body)
            .map_err(|_| LlmError::InvalidRequest("the request cannot be written".to_owned()))?;
        let response = self.open(url, headers, Some(&bytes), 0).await?;
        Ok(event_stream(response, decoder, self.config.idle_timeout))
    }

    /// Reads `url` as JSON, with the same retries and refusals as a stream. A body longer than
    /// `max_bytes` is an error, not a truncated list: an address the owner typed may answer with
    /// anything.
    pub(crate) async fn get_json(
        &self,
        url: &str,
        headers: &[(&str, &str)],
        max_bytes: usize,
    ) -> Result<Value, LlmError> {
        let mut response = self
            .open(url, headers, None, self.config.max_retries)
            .await?;
        let mut body = Vec::new();
        let read = async {
            while let Some(chunk) = response.chunk().await.map_err(|error| {
                LlmError::Network(scrub(&error.without_url().to_string(), self.key()))
            })? {
                if body.len() + chunk.len() > max_bytes {
                    return Err(LlmError::Stream(
                        "the answer is too long to read".to_owned(),
                    ));
                }
                body.extend_from_slice(&chunk);
            }
            Ok(())
        };
        tokio::time::timeout(self.config.json_timeout, read)
            .await
            .map_err(|_| LlmError::Network("the provider stopped answering".to_owned()))??;
        serde_json::from_slice(&body)
            .map_err(|_| LlmError::Stream("the answer is not the provider's format".to_owned()))
    }

    /// The answer's headers, after as many tries as a temporary failure allows. Nothing has been
    /// read from the stream yet, so no retry can repeat output a caller already saw.
    async fn open(
        &self,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
        retries: u32,
    ) -> Result<reqwest::Response, LlmError> {
        let mut attempt = 0;
        loop {
            let error = match self.once(url, headers, body).await {
                Ok(response) => return Ok(response),
                Err(error) => error,
            };
            if !error.is_temporary() || attempt >= retries {
                return Err(error);
            }
            let Some(wait) = self.wait_before_retry(attempt, &error) else {
                return Err(error);
            };
            tracing::debug!(%error, attempt, ?wait, "a model call failed before its first byte; retrying");
            tokio::time::sleep(wait).await;
            attempt += 1;
        }
    }

    async fn once(
        &self,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<reqwest::Response, LlmError> {
        // A body means a streaming call; none means a plain read of JSON.
        let mut request = match body {
            Some(bytes) => self
                .client
                .post(url)
                .header("content-type", "application/json")
                .header("accept", "text/event-stream")
                .body(bytes.to_vec()),
            None => self.client.get(url).header("accept", "application/json"),
        };
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let limit = if body.is_some() {
            self.config.first_byte_timeout
        } else {
            self.config.json_timeout
        };
        let sent = tokio::time::timeout(limit, request.send())
            .await
            .map_err(|_| LlmError::Network("the provider did not answer in time".to_owned()))?;
        let mut response = sent.map_err(|error| {
            // The text of a transport error can carry the address, never a header.
            LlmError::Network(scrub(&error.without_url().to_string(), self.key()))
        })?;
        let status = response.status();
        let verdict = self
            .inspector
            .as_ref()
            .and_then(|inspector| inspector.inspect(status.as_u16(), response.headers()));
        if status.is_success() {
            return Ok(response);
        }
        let wait = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(retry_after);
        if let Some(error) = verdict {
            return Err(error);
        }
        let text = self.error_body(&mut response).await;
        if status.as_u16() == 429 {
            // The error says only that there is a limit; which one is in the provider's words.
            let why = reason(&text, self.key());
            tracing::info!(%why, ?wait, "the provider limits the calls");
        }
        Err(refusal(status.as_u16(), wait, &text, self.key()))
    }

    async fn error_body(&self, response: &mut reqwest::Response) -> String {
        let mut text = Vec::new();
        let read = async {
            while text.len() < MAX_ERROR_BODY {
                match response.chunk().await {
                    Ok(Some(chunk)) => text.extend_from_slice(&chunk),
                    _ => break,
                }
            }
        };
        // A body that never ends costs only the explanation.
        let _ = tokio::time::timeout(self.config.json_timeout, read).await;
        String::from_utf8_lossy(&text).into_owned()
    }

    /// How long to wait before try `attempt + 1`, or `None` when the provider asked for longer
    /// than this client waits. Exponential, with half of it random so that many agents hitting
    /// one limit do not all come back together.
    fn wait_before_retry(&self, attempt: u32, error: &LlmError) -> Option<Duration> {
        let ceiling = self
            .config
            .backoff_base
            .saturating_mul(2u32.saturating_pow(attempt))
            .min(self.config.backoff_max);
        let jitter = f64::from(random_u32()) / f64::from(u32::MAX);
        let backoff = ceiling.mul_f64(0.5 + 0.5 * jitter);
        match error {
            LlmError::RateLimited {
                retry_after: Some(asked),
            } => (*asked <= self.config.max_retry_after).then(|| backoff.max(*asked)),
            _ => Some(backoff),
        }
    }
}

fn random_u32() -> u32 {
    // Jitter needs no quality; with no random source, no jitter.
    getrandom::u32().unwrap_or(0)
}
