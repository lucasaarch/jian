//! Tools whose calls are seen while they run.

use std::sync::atomic::{AtomicUsize, Ordering};

use jian_llm::{Event, StopReason, ToolCall, ToolSpec};
use jian_runtime::{Family, Guarded, Tool, ToolEnv};
use serde_json::Value;
use tokio::sync::Barrier;

use super::*;

/// What the fake tools of one test share.
pub(super) struct World {
    pub(super) value: Mutex<String>,
    /// Two reads that wait for one another: it is passed only when both are in flight.
    pub(super) both: Barrier,
    pub(super) now: AtomicUsize,
    pub(super) calls: Mutex<Vec<String>>,
}

impl World {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self {
            value: Mutex::new("old".to_owned()),
            both: Barrier::new(2),
            now: AtomicUsize::new(0),
            calls: Mutex::default(),
        })
    }
}

struct Inside(Arc<World>);

impl Drop for Inside {
    fn drop(&mut self) {
        self.0.now.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Does {
    /// Reads the value.
    Read,
    /// Reads it once two are reading.
    ReadTogether,
    /// Changes it.
    Write,
    /// Answers half a mebibyte.
    Large,
    /// Never answers.
    Hang,
}

pub(super) struct Fake {
    pub(super) world: Arc<World>,
    pub(super) name: &'static str,
    pub(super) does: Does,
}

impl Tool for Fake {
    fn name(&self) -> &'static str {
        self.name
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: self.name.to_owned(),
            description: "Reads or changes the value.".to_owned(),
            input_schema: json!({ "type": "object", "properties": { "n": {} } }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn read_only(&self) -> bool {
        self.does != Does::Write
    }

    fn guarded(&self) -> Guarded {
        Guarded::Service
    }

    fn composable(&self) -> bool {
        true
    }

    fn parallel(&self) -> bool {
        self.read_only()
    }

    fn family(&self) -> Family {
        Family::Account("fakes".to_owned())
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            self.world
                .calls
                .lock()
                .unwrap()
                .push(format!("{} {}", env.call_id, input));
            self.world.now.fetch_add(1, Ordering::SeqCst);
            let _inside = Inside(self.world.clone());
            match self.does {
                Does::Read => {}
                Does::ReadTogether => {
                    self.world.both.wait().await;
                }
                Does::Write => "new".clone_into(&mut self.world.value.lock().unwrap()),
                Does::Large => return Ok(json!(vec!["SECRET-BULK"; 40_000]).to_string()),
                Does::Hang => std::future::pending::<()>().await,
            }
            Ok(self.world.value.lock().unwrap().clone())
        })
    }
}

pub(super) fn with(world: &Arc<World>, tools: &[(&'static str, Does)]) -> Tools {
    standard_tools().with_all(tools.iter().map(|(name, does)| {
        Arc::new(Fake {
            world: world.clone(),
            name,
            does: *does,
        }) as Arc<dyn Tool>
    }))
}

/// A turn that makes several calls: `(id, tool)`.
pub(super) fn calls(these: &[(&str, &str)]) -> Vec<Script> {
    let mut turn: Vec<Script> = these
        .iter()
        .map(|(id, name)| {
            Script::Event(Event::ToolCall(ToolCall {
                id: (*id).to_owned(),
                name: (*name).to_owned(),
                input: json!({ "n": id }),
            }))
        })
        .collect();
    turn.push(Script::Event(Event::Done(StopReason::ToolUse)));
    turn
}

pub(super) fn parts(set: &Setup, tools: Tools, turns: Vec<Vec<Script>>) -> Parts<'_> {
    let mut parts = Parts::new(set, turns, FakeMachineScript::default());
    parts.tools = tools;
    parts
}

/// The results a request gives the model, in order: the call, the text and whether it failed.
pub(super) fn results(request: &jian_llm::Request) -> Vec<(String, String, bool)> {
    let parts = request.messages.iter().flat_map(|message| &message.parts);
    parts
        .filter_map(|part| match part {
            Part::ToolResult { id, text, is_error } => Some((id.clone(), text.clone(), *is_error)),
            _ => None,
        })
        .collect()
}
