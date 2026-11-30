//! Tools that only count: what was called, in what order and how much at once.

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use tokio::sync::Notify;

use super::kept::Kept;
use super::run::{CallError, Calls, Found, Limits, run_plan};

pub(crate) const ROOM: usize = 16_000;

pub(crate) type Answer = Box<dyn Fn(&Value) -> Result<String, CallError> + Send + Sync>;

/// A tool: whether it only reads, what it needs, how long it takes and what it answers.
pub(crate) struct Fake {
    read_only: bool,
    required: &'static [&'static str],
    takes: Duration,
    answer: Answer,
}

#[derive(Default)]
pub(crate) struct World {
    pub(crate) tools: BTreeMap<&'static str, Fake>,
    pub(crate) log: Mutex<Vec<String>>,
    pub(crate) now: AtomicUsize,
    pub(crate) most: AtomicUsize,
    pub(crate) writing: AtomicUsize,
    /// Set when a call that changes something ran beside any other.
    pub(crate) overlapped: AtomicUsize,
    pub(crate) started: Notify,
}

/// Counts a call as running until it ends or is dropped.
pub(crate) struct Inside<'a>(&'a World, bool);

impl Drop for Inside<'_> {
    fn drop(&mut self) {
        self.0.now.fetch_sub(1, Ordering::SeqCst);
        if self.1 {
            self.0.writing.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

impl World {
    pub(crate) fn tool(
        mut self,
        name: &'static str,
        read_only: bool,
        answer: impl Fn(&Value) -> Result<String, CallError> + Send + Sync + 'static,
    ) -> Self {
        self.tools.insert(
            name,
            Fake {
                read_only,
                required: &[],
                takes: Duration::ZERO,
                answer: Box::new(answer),
            },
        );
        self
    }

    pub(crate) fn needing(mut self, name: &'static str, required: &'static [&'static str]) -> Self {
        self.tools.get_mut(name).unwrap().required = required;
        self
    }

    pub(crate) fn taking(mut self, name: &'static str, takes: Duration) -> Self {
        self.tools.get_mut(name).unwrap().takes = takes;
        self
    }

    pub(crate) fn log(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }

    pub(crate) fn calls(&self) -> usize {
        self.log().len()
    }
}

impl Calls for World {
    fn find(&self, tool: &str) -> Found {
        match self.tools.get(tool) {
            Some(fake) => Found::Ready {
                read_only: fake.read_only,
                required: fake.required.iter().map(|key| (*key).to_owned()).collect(),
            },
            None if tool == "shell" => {
                Found::Not("`shell` is called directly, not in a plan".into())
            }
            None => Found::Not(format!("there is no tool `{tool}`; near: list(q: string)")),
        }
    }

    fn signature(&self, tool: &str) -> String {
        format!("Call it as {tool}(id: number)")
    }

    fn call<'a>(&'a self, tool: &'a str, input: Value) -> BoxFuture<'a, Result<String, CallError>> {
        Box::pin(async move {
            let fake = &self.tools[tool];
            self.log.lock().unwrap().push(format!("{tool} {input}"));
            let beside = self.now.fetch_add(1, Ordering::SeqCst);
            if !fake.read_only {
                self.writing.fetch_add(1, Ordering::SeqCst);
            }
            let inside = Inside(self, !fake.read_only);
            self.most.fetch_max(beside + 1, Ordering::SeqCst);
            if beside > 0 && self.writing.load(Ordering::SeqCst) > 0 {
                self.overlapped.fetch_add(1, Ordering::SeqCst);
            }
            self.started.notify_waiters();
            self.started.notify_one();
            tokio::time::sleep(fake.takes).await;
            tokio::task::yield_now().await;
            let answer = (fake.answer)(&input);
            drop(inside);
            answer
        })
    }

    fn result<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Option<String>, CallError>> {
        Box::pin(async move {
            Ok(match id {
                "812" => Some(json!({"items": [1, 2, 3]}).to_string()),
                "m41.0" => Some("x".repeat(1_100_000)),
                _ => None,
            })
        })
    }
}

pub(crate) fn failed(text: &str) -> Result<String, CallError> {
    Err(CallError::Failed(text.to_owned()))
}

pub(crate) fn office() -> World {
    World::default()
        .tool("members", true, |_| {
            Ok(json!([
                {"id": 1, "name": "Ana", "level": "senior"},
                {"id": 2, "name": "Bo", "level": "junior"},
                {"id": 3, "name": "Cy", "level": "senior"}
            ])
            .to_string())
        })
        .tool("budget", true, |input| {
            let limit = if input["level"] == "senior" { 20 } else { 5 };
            Ok(json!({"level": input["level"], "limit": limit}).to_string())
        })
        .tool("expenses", true, |input| {
            let amounts: Vec<Value> = (0..input["user"].as_i64().unwrap_or(0))
                .map(|_| json!({"amount": 9.5, "receipt": "x".repeat(10_000)}))
                .collect();
            Ok(Value::Array(amounts).to_string())
        })
        .tool("text", true, |_| Ok("INFO a\nERROR b\nINFO c".to_owned()))
        .tool("send", false, |input| {
            Ok(format!("sent to {}", input["to"]))
        })
        .tool("pick", true, |input| {
            if input["id"] == 2 {
                failed("404 not found\nmore of it")
            } else {
                Ok(json!({"id": input["id"]}).to_string())
            }
        })
        .tool("write", false, |input| {
            if input["id"] == 3 {
                failed("409 conflict")
            } else {
                Ok("done".to_owned())
            }
        })
        .tool("refused", true, |_| {
            Err(CallError::Refused(
                "Not run: the guard rail refused this".into(),
            ))
        })
}

pub(crate) async fn plan(world: &World, input: Value) -> Result<String, String> {
    let kept = Mutex::new(Kept::default());
    run_plan(&input, world, &kept, ROOM, &Limits::default()).await
}

pub(crate) fn json_of(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or_else(|e| panic!("{e}: {text}"))
}
