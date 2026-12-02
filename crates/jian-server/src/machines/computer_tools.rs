//! The agent's `computer` tool: the screen, the pointer and the keys of the computer the gateway is
//! on, which is the person's own.
//!
//! A run has it only where the host gave the gateway a [`Computer`], the model reads pictures, and
//! someone asked for the run. The work is `jian-remote`'s: a helper process, a seat per agent and
//! conversation, and no action on a screen another one changed. Here is who may act, what the model
//! reads of it, and what stops it: the run's end, and the person ([`Computer::interrupt`]).

use std::collections::HashSet;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_protocol::machine::{
    ComputerAction, ComputerErrorCode, ComputerSeat, ComputerTask, Delivery, TaskResult,
};
pub use jian_remote::computer::HelperCommand;
use jian_remote::computer::{ComputerSession, run_computer_task};
use jian_runtime::{COMPUTER, Family, Guarded, Tool, ToolEnv};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::machines::pointer::AgentPointer;

/// The name of the tool.
pub const TOOL: &str = "computer";
/// The longest an action takes. A long `wait` is within it.
const TIMEOUT: Duration = Duration::from_secs(30);
/// How often pointers nobody moves are looked at.
const TICK: Duration = Duration::from_secs(5);
const MAX_TEXT_CHARS: usize = 4000;
const MAX_WAIT_SECONDS: f64 = 5.0;
const MAX_LINES: u32 = 100;

/// The screen of this computer, and who uses it. One per process: there is one screen.
pub struct Computer {
    session: Arc<ComputerSession>,
    /// The runs that used it and did not end, and those of them the person stopped.
    runs: watch::Sender<Runs>,
    /// Ends what is being done. Another takes its place each time.
    doing: Mutex<CancellationToken>,
}

impl std::fmt::Debug for Computer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Computer").finish_non_exhaustive()
    }
}

#[derive(Default)]
struct Runs {
    using: HashSet<String>,
    stopped: HashSet<String>,
}

impl Computer {
    /// The screen, through the helper that `command` starts when it is first needed.
    #[must_use]
    pub fn new(command: HelperCommand) -> Arc<Self> {
        Arc::new(Self {
            session: Arc::new(ComputerSession::new(Some(command))),
            runs: watch::Sender::default(),
            doing: Mutex::default(),
        })
    }

    /// Tells when the screen begins and ceases to be used.
    #[must_use]
    pub fn uses(&self) -> Uses {
        Uses {
            runs: self.runs.subscribe(),
            last: false,
        }
    }

    /// The person takes their computer back: what is being done ends there, and so does each run that
    /// uses the screen.
    pub fn interrupt(&self) {
        let before = {
            let mut doing = self.doing.lock().unwrap_or_else(PoisonError::into_inner);
            std::mem::take(&mut *doing)
        };
        before.cancel();
        self.runs.send_modify(|runs| {
            let using = std::mem::take(&mut runs.using);
            runs.stopped.extend(using);
        });
    }

    /// Resolves when the person stopped `run` by taking their computer back.
    pub(crate) async fn interrupted(&self, run: &str) {
        let mut runs = self.runs.subscribe();
        // It is closed only with this, which the caller holds.
        let _ = runs.wait_for(|runs| runs.stopped.contains(run)).await;
    }

    /// `run` ended: its pointer leaves the screen.
    pub(crate) async fn leave(&self, run: &str, seat: &str) {
        let used = self.runs.send_if_modified(|runs| {
            let using = runs.using.remove(run);
            runs.stopped.remove(run) || using
        });
        if used {
            let gone = ComputerTask {
                session: Some(ComputerSeat {
                    id: seat.into(),
                    name: String::new(),
                    color: String::new(),
                }),
                ..bare(ComputerAction::EndSession)
            };
            let _ = self.session.act(&gone).await;
        }
    }

    /// Looks after the pointers nobody moves until `until`, and takes all of them away then.
    pub async fn look_after(&self, until: CancellationToken) {
        loop {
            tokio::select! {
                () = until.cancelled() => break,
                () = tokio::time::sleep(TICK) => self.session.tick().await,
            }
        }
        self.session.end().await;
    }

    /// One action of `run`. It goes on by itself, so a run that is dropped half way through one ends
    /// it as it should be ended, and not where it happened to be.
    async fn act(&self, run: &str, task: ComputerTask) -> TaskResult {
        let doing = {
            let doing = self.doing.lock().unwrap_or_else(PoisonError::into_inner);
            doing.child_token()
        };
        let known = self.runs.send_if_modified(|runs| {
            !runs.stopped.contains(run) && {
                runs.using.insert(run.to_owned());
                true
            }
        });
        if !known {
            return TaskResult::failed("computer", "The person took their computer back.");
        }
        let _ends = doing.clone().drop_guard();
        let session = Arc::clone(&self.session);
        let done = tokio::spawn(async move {
            run_computer_task("computer", &task, TIMEOUT, &doing, &session).await
        });
        done.await
            .unwrap_or_else(|error| TaskResult::failed("computer", error.to_string()))
    }
}

/// When the screen begins and ceases to be used: see [`Computer::uses`].
pub struct Uses {
    runs: watch::Receiver<Runs>,
    last: bool,
}

impl Uses {
    /// Whether it is used, once that is not what it was. `None` when nobody will use it any more.
    pub async fn next(&mut self) -> Option<bool> {
        let last = self.last;
        let runs = self.runs.wait_for(|runs| runs.using.is_empty() == last);
        self.last = !runs.await.ok()?.using.is_empty();
        Some(self.last)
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
    }
}

/// The tool, over `computer`.
pub(crate) fn computer_tool(computer: &Arc<Computer>) -> Arc<dyn Tool> {
    Arc::new(Use {
        computer: Arc::clone(computer),
    })
}

struct Use {
    computer: Arc<Computer>,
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
            description: "Uses this computer's screen as a hand would, where no file, command or \
                          page tool does it. Take a screenshot first, and again after what changes \
                          the screen: coordinates are pixels of your last one. A failure that says \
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
            };
            let result = self.computer.act(env.run, task).await;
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
    if action != ComputerAction::Screenshot {
        return Ok("done".to_owned());
    }
    let (Some(width), Some(height)) = (done.width_px, done.height_px) else {
        return Err("no picture of the screen came".to_owned());
    };
    env.machine.show("image/jpeg", result.stdout);
    let note = result.stderr;
    Ok(
        format!("{width}x{height} pixels, after these results. {note}")
            .trim()
            .to_owned(),
    )
}
