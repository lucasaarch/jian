//! The connections to providers, kept between calls: opening one (DNS, TCP, TLS) takes longer
//! than everything else the gateway does before a model is asked.
//!
//! A provider is made anew for each run, with that run's key, so the connections cannot be its
//! own. A request carries its key with it and the client keeps no cookie, so nothing of one
//! account is on a connection the next one uses.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use crate::LlmError;

/// How long an unused connection is kept. Longer than people take between two messages.
const KEPT_IDLE: Duration = Duration::from_mins(5);
/// How often an HTTP/2 connection is asked whether it is alive, used or not, and how long it may
/// take to say so. A network that changed under it is found out in their sum at most, and a call
/// sent into it meanwhile fails before its first byte and is made again.
const PING_EVERY: Duration = Duration::from_secs(10);
const PING_TIMEOUT: Duration = Duration::from_secs(5);
/// How far the wall clock may get ahead of the monotonic one, which stands still while a computer
/// sleeps, before the connections are taken for dead.
const ASLEEP: Duration = Duration::from_secs(5);

struct Open {
    client: reqwest::Client,
    seen: (SystemTime, Instant),
}

/// The connections every call with one [`HttpConfig`](crate::HttpConfig) goes out on. Cloning
/// shares them. They belong to the tokio runtime of their first call, so there is one of these per
/// gateway and no process-wide one.
#[derive(Clone, Default)]
pub struct Connections(Arc<Mutex<Option<Open>>>);

impl std::fmt::Debug for Connections {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Connections")
    }
}

impl Connections {
    /// The client that holds them. `connect_timeout` is the first caller's for all.
    pub(crate) fn client(&self, connect_timeout: Duration) -> Result<reqwest::Client, LlmError> {
        let now = (SystemTime::now(), Instant::now());
        let mut open = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(open) = open.as_mut()
            && !slept(open.seen, now)
        {
            open.seen = now;
            return Ok(open.client.clone());
        }
        let client = build(connect_timeout)?;
        *open = Some(Open {
            client: client.clone(),
            seen: now,
        });
        Ok(client)
    }
}

/// Whether the computer slept between two readings of its clocks. A wall clock that was set
/// forward looks the same, and costs a connection.
fn slept(then: (SystemTime, Instant), now: (SystemTime, Instant)) -> bool {
    let wall = now.0.duration_since(then.0).unwrap_or_default();
    wall.saturating_sub(now.1.saturating_duration_since(then.1)) > ASLEEP
}

fn build(connect_timeout: Duration) -> Result<reqwest::Client, LlmError> {
    // reqwest's rustls has no crypto provider of its own here (see the workspace manifest):
    // ring is installed before the first client. An error only means one is installed.
    drop(rustls::crypto::ring::default_provider().install_default());
    reqwest::Client::builder()
        .connect_timeout(connect_timeout)
        // The key must reach only the address it was given for.
        .redirect(reqwest::redirect::Policy::none())
        .pool_idle_timeout(KEPT_IDLE)
        .http2_keep_alive_interval(PING_EVERY)
        .http2_keep_alive_timeout(PING_TIMEOUT)
        .http2_keep_alive_while_idle(true)
        .build()
        .map_err(|_| LlmError::Config("the HTTP client could not be built"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connections_are_not_trusted_after_a_sleep() {
        let then = (SystemTime::now(), Instant::now());
        let minute = Duration::from_mins(1);
        assert!(!slept(then, (then.0 + minute, then.1 + minute)));
        assert!(slept(
            then,
            (then.0 + minute, then.1 + Duration::from_secs(1))
        ));
        // A wall clock set back is not a sleep.
        assert!(!slept(then, (then.0 - minute, then.1 + minute)));
    }
}
