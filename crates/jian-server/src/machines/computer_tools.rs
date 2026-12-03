//! The agent's `computer` tool: the screen, the pointer and the keys of the computer it works on.
//!
//! That is the connected machine of the conversation, which gets each action as a computer task
//! through the hub ([`Remote`]). The work is its `jian-remote` worker's: a helper process, a seat
//! per agent and conversation, and no action on a screen another one changed.
//! Here is who may act, what the model reads of it, and what stops it: the run's end, and the
//! person taking their computer back.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_protocol::machine::{
    ComputerAction, ComputerErrorCode, ComputerSeat, ComputerTask, Delivery, TaskResult,
};
use jian_runtime::{COMPUTER, Family, Guarded, Tool, ToolEnv};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::watch;

use crate::machines::pointer::AgentPointer;

mod remote;

pub(crate) use remote::Remote;

/// The name of the tool.
pub const TOOL: &str = "computer";
/// The longest an action takes. A long `wait` is within it.
const TIMEOUT: Duration = Duration::from_secs(30);
/// What the model reads once the person took their computer back.
const TOOK_BACK: &str = "The person took their computer back.";
const MAX_TEXT_CHARS: usize = 4000;
const MAX_WAIT_SECONDS: f64 = 5.0;
const MAX_LINES: u32 = 100;

/// The runs that used a screen and did not end, and those of them the person stopped.
#[derive(Default)]
struct Runs {
    using: HashSet<String>,
    stopped: HashSet<String>,
}

/// Who is on the screens of the connected machines.
#[derive(Default)]
struct Seats {
    runs: watch::Sender<Runs>,
}

impl Seats {
    /// `run` acts: `false` when the person already stopped it.
    fn begin(&self, run: &str) -> bool {
        self.runs.send_if_modified(|runs| {
            !runs.stopped.contains(run) && {
                runs.using.insert(run.to_owned());
                true
            }
        })
    }

    /// `run` is stopped.
    fn stop(&self, run: &str) {
        self.runs.send_modify(|runs| {
            runs.using.remove(run);
            runs.stopped.insert(run.to_owned());
        });
    }

    /// Resolves when `run` was stopped.
    async fn interrupted(&self, run: &str) {
        let mut runs = self.runs.subscribe();
        // It is closed only with this, which the caller holds.
        let _ = runs.wait_for(|runs| runs.stopped.contains(run)).await;
    }

    /// `run` ended: whether it had used the screen, and so has a pointer to take away.
    fn end(&self, run: &str) -> bool {
        self.runs.send_if_modified(|runs| {
            let using = runs.using.remove(run);
            runs.stopped.remove(run) || using
        })
    }
}

/// Who has the pointer: an agent in a conversation.
pub(crate) fn seat(agent: &str, thread: &str) -> String {
    format!("{agent}/{thread}")
}

fn bare(action: ComputerAction) -> ComputerTask {
    ComputerTask {
        action,
        coordinate: None,
        start_coordinate: None,
        text: None,
        key: None,
        scroll_direction: None,
        scroll_amount: None,
        duration: None,
        session: None,
        after: false,
    }
}

/// What changes the screen, and so is answered with the screenshot that follows it.
fn changes_the_screen(action: ComputerAction) -> bool {
    use ComputerAction::{DoubleClick, Key, LeftClick, LeftClickDrag, RightClick, Scroll, Type};
    matches!(
        action,
        LeftClick | RightClick | DoubleClick | LeftClickDrag | Type | Key | Scroll
    )
}

/// The tool over the screen of the machine the conversation works on.
pub(crate) fn machine_screen_tool(remote: &Arc<Remote>) -> Arc<dyn Tool> {
    Arc::new(Use {
        remote: Arc::clone(remote),
    })
}

struct Use {
    remote: Arc<Remote>,
}

/// What the model writes: as the models are taught to, where the protocol has names of its own.
#[derive(Deserialize)]
struct Asked {
    action: ComputerAction,
    coordinate: Option<[i64; 2]>,
    start_coordinate: Option<[i64; 2]>,
    text: Option<String>,
    key: Option<String>,
    scroll_direction: Option<jian_protocol::machine::ScrollDirection>,
    scroll_amount: Option<u32>,
    duration: Option<f64>,
}

impl Tool for Use {
    fn name(&self) -> &'static str {
        TOOL
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: TOOL.to_owned(),
            description: "Uses the screen of the computer you work on as a hand would, where no file, command or \
                          page tool does it. Take a screenshot first: coordinates are pixels of \
                          your last one. A click, type, key, scroll or drag answers with the screen \
                          after it; take a screenshot when one came without it. A failure that says \
                          nothing was sent may be tried again; after any other, look first. The \
                          person sees your pointer, and their mouse stays theirs. Passwords, codes, \
                          cards, paying, and allowing anything the system asks are the person's. \
                          `end_session` when you are done."
                .to_owned(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "action": { "enum": ["screenshot", "left_click", "right_click", "double_click", "mouse_move", "type", "key", "scroll", "left_click_drag", "wait", "end_session"] },
                    "coordinate": { "type": "array", "items": { "type": "integer" }, "description": "[x, y]. Where a drag ends." },
                    "start_coordinate": { "type": "array", "items": { "type": "integer" }, "description": "Where a drag begins." },
                    "text": { "type": "string", "description": "What to type where the keyboard is." },
                    "key": { "type": "string", "description": "A key or keys together, such as return or cmd+s." },
                    "scroll_direction": { "enum": ["up", "down", "left", "right"] },
                    "scroll_amount": { "type": "integer", "description": "Lines, 3 when left out." },
                    "duration": { "type": "number", "description": "Seconds to wait, up to 5." }
                },
                "required": ["action"]
            }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn family(&self) -> Family {
        COMPUTER
    }

    /// What is typed may be typed into a terminal.
    fn guarded(&self) -> Guarded {
        Guarded::Command
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let asked: Asked = serde_json::from_value(input.clone())
                .map_err(|e| format!("that is not something to do on the screen: {e}"))?;
            if asked
                .text
                .as_ref()
                .is_some_and(|text| text.chars().count() > MAX_TEXT_CHARS)
            {
                return Err(format!(
                    "at most {MAX_TEXT_CHARS} characters are typed at once"
                ));
            }
            let pointer = AgentPointer::of(env.db, env.ctx, env.agent).await;
            let task = ComputerTask {
                action: asked.action,
                coordinate: asked.coordinate,
                start_coordinate: asked.start_coordinate,
                text: asked.text,
                key: asked.key,
                scroll_direction: asked.scroll_direction,
                scroll_amount: asked.scroll_amount.map(|lines| lines.clamp(1, MAX_LINES)),
                duration: asked
                    .duration
                    .map(|seconds| seconds.clamp(0.0, MAX_WAIT_SECONDS)),
                session: Some(ComputerSeat {
                    id: seat(env.agent.as_str(), env.thread.as_str()).into(),
                    name: pointer.name,
                    color: pointer.color,
                }),
                after: changes_the_screen(asked.action),
            };
            let result = self.remote.act(env, task).await;
            said(asked.action, result, env)
        })
    }
}

fn said(action: ComputerAction, result: TaskResult, env: &ToolEnv<'_>) -> Result<String, String> {
    let Some(done) = result.computer else {
        return Err(result.stderr);
    };
    if !done.ok {
        let error = done
            .error
            .unwrap_or_else(|| "it could not be done".to_owned());
        return Err(match (done.code, done.delivery) {
            // They say it themselves, or it is of no use to try again.
            (
                Some(
                    ComputerErrorCode::ScreenChanged
                    | ComputerErrorCode::Timeout
                    | ComputerErrorCode::PolicyDenied,
                ),
                _,
            ) => error,
            (Some(ComputerErrorCode::PermDenied), _) => {
                format!("{error} It is the person's to allow: tell them, and do not try again.")
            }
            (_, Some(Delivery::NotDelivered)) => format!("{error} Nothing was sent."),
            _ => format!("{error} Part of it may have been done: look before anything else."),
        });
    }
    let shot = action == ComputerAction::Screenshot;
    if !shot && !changes_the_screen(action) {
        return Ok("done".to_owned());
    }
    let (Some(width), Some(height)) = (done.width_px, done.height_px) else {
        if shot {
            return Err("no picture of the screen came".to_owned());
        }
        // A worker from before `after`, or one whose picture failed: the action itself worked.
        return Ok(
            "done; no picture came with it: take a screenshot to see the screen now".to_owned(),
        );
    };
    let note = result.stderr;
    let said = match (shot, done.unchanged) {
        // The worker sends a seat's picture once: the model has it, and sees nothing new.
        (true, true) => "The screen has not changed since your last screenshot.".to_owned(),
        (false, true) => {
            "done; the screen did not change: your last screenshot still shows it.".to_owned()
        }
        (true, false) => format!("{width}x{height} pixels, after these results."),
        (false, false) => {
            format!("done; the screen after it: {width}x{height} pixels, after these results.")
        }
    };
    if !done.unchanged {
        env.machine.show("image/jpeg", result.stdout);
    }
    Ok(format!("{said} {note}").trim().to_owned())
}
