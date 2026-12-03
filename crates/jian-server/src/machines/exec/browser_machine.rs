//! The browser of a connected machine, as `jian_browser` knows one: the desktop app's web view,
//! which the person sees, driven over the machine link one task per operation. The `browser_*`
//! tools and the reading and acting code of `jian_browser` run on it unchanged, as they do on the
//! gateway's own engine.
//!
//! A page is held by the worker under an id its `open` answered. It closes with `close`, with
//! the idle close of [`Sessions`] (a `close` task), and when the worker's connection goes: an id
//! of a connection that went answers `closed`, and [`Sessions`] then forgets the page.
//!
//! `browser_policy()` does not reach here: the page runs on the person's computer and reaches the
//! network the person has, as a shell task on that machine does.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::Engine as _;
use futures_util::future::BoxFuture;
use jian_browser::act::{Input, Key};
use jian_browser::read::Evaluates;
use jian_browser::{Browser, BrowserError, Page, Session, Sessions, Who};
use jian_protocol::machine::{
    BrowserAnswer, BrowserInput, BrowserKey, BrowserProblem, BrowserTask, TaskSpec,
};
use jian_store::{Database, MachineId, Run, TenantCtx, TenantId, ThreadMachine};
use serde_json::Value;

use super::HubMachine;
use crate::{DispatchError, MachineHub};

/// How long one operation may take on the machine: past the engine's own limits
/// (`jian_browser::COMMAND_TIMEOUT_MS`, `LAUNCH_TIMEOUT_MS`), so those are what cut a slow page.
const OPERATION_TIMEOUT: Duration = Duration::from_secs(60);

/// How long a page nobody uses stays open on the machine, as on the gateway's own engine.
const PAGE_IDLE: Duration = Duration::from_mins(10);

/// The pages the runs hold on the machines' browsers, one [`Sessions`] per machine of a tenant.
pub(crate) struct MachinePages {
    hub: MachineHub,
    kept: Mutex<HashMap<(TenantId, MachineId), Arc<Sessions>>>,
}

impl MachinePages {
    pub(crate) fn new(hub: MachineHub) -> Self {
        Self {
            hub,
            kept: Mutex::default(),
        }
    }

    /// The pages of the machine `run`'s conversation works on, when that machine is connected
    /// and has a browser. The tenant is the run's own: a conversation that names another
    /// tenant's machine finds nothing under its own.
    pub(crate) async fn of(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        run: &Run,
    ) -> Option<Arc<Sessions>> {
        let Ok(Some(ThreadMachine::Machine(machine))) =
            db.thread_machine(ctx, &run.thread, &run.agent).await
        else {
            return None;
        };
        let tenant = ctx.id();
        if !self.hub.has_browser(tenant, &machine) {
            return None;
        }
        let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        let sessions = kept
            .entry((tenant.clone(), machine.clone()))
            .or_insert_with(|| {
                let browser = MachineBrowser(Arc::new(HubMachine::new(
                    self.hub.clone(),
                    tenant.clone(),
                    machine,
                )));
                Arc::new(Sessions::new(Arc::new(browser), PAGE_IDLE))
            });
        Some(Arc::clone(sessions))
    }
}

/// One machine's browser.
struct MachineBrowser(Arc<HubMachine>);

impl MachineBrowser {
    async fn opened(&self, task: BrowserTask) -> Result<Option<Box<dyn Session>>, BrowserError> {
        match ask(&self.0, task).await? {
            BrowserAnswer::Opened { page } => Ok(Some(Box::new(MachineSession {
                machine: Arc::clone(&self.0),
                page,
                dress: Mutex::default(),
            }))),
            BrowserAnswer::Done => Ok(None),
            other => Err(unexpected(&other)),
        }
    }
}

impl Browser for MachineBrowser {
    fn engine(&self) -> &'static str {
        "machine"
    }

    fn open(&self) -> BoxFuture<'_, Result<Box<dyn Session>, BrowserError>> {
        Box::pin(async {
            self.opened(BrowserTask::Open { name: None })
                .await?
                .ok_or(BrowserError::Closed)
        })
    }

    fn open_named<'a>(
        &'a self,
        name: &'a str,
    ) -> BoxFuture<'a, Result<Box<dyn Session>, BrowserError>> {
        Box::pin(async move {
            let name = Some(name.to_owned());
            self.opened(BrowserTask::Open { name })
                .await?
                .ok_or(BrowserError::Closed)
        })
    }

    fn front<'a>(
        &'a self,
        name: &'a str,
    ) -> BoxFuture<'a, Result<Option<Box<dyn Session>>, BrowserError>> {
        Box::pin(self.opened(BrowserTask::Front {
            name: name.to_owned(),
        }))
    }
}

/// A page on the machine, by the worker's id for it.
struct MachineSession {
    machine: Arc<HubMachine>,
    page: String,
    /// Whose pointer to show, said with the next operation: dressing is not something to wait
    /// for, and a task of its own could reach the page after what follows it.
    dress: Mutex<Option<Who>>,
}

impl MachineSession {
    async fn ask(&self, task: BrowserTask) -> Result<BrowserAnswer, BrowserError> {
        let dress = self
            .dress
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(who) = dress {
            let dressed = BrowserTask::Dress {
                page: self.page.clone(),
                name: who.name,
                color: who.color,
            };
            ask(&self.machine, dressed).await?;
        }
        ask(&self.machine, task).await
    }

    async fn page_of(&self, task: BrowserTask) -> Result<Page, BrowserError> {
        match self.ask(task).await? {
            BrowserAnswer::Page { url, title } => Ok(Page { url, title }),
            other => Err(unexpected(&other)),
        }
    }

    async fn bytes(&self, task: BrowserTask) -> Result<Vec<u8>, BrowserError> {
        match self.ask(task).await? {
            BrowserAnswer::Bytes { base64 } => base64::engine::general_purpose::STANDARD
                .decode(base64)
                .map_err(|_| BrowserError::Launch("the machine sent unreadable bytes".to_owned())),
            other => Err(unexpected(&other)),
        }
    }

    fn id(&self) -> String {
        self.page.clone()
    }
}

impl Evaluates for MachineSession {
    fn evaluate<'a>(&'a self, expression: &'a str) -> BoxFuture<'a, Result<Value, BrowserError>> {
        Box::pin(async move {
            let task = BrowserTask::Evaluate {
                page: self.id(),
                expression: expression.to_owned(),
            };
            match self.ask(task).await? {
                BrowserAnswer::Value { value } => Ok(value),
                other => Err(unexpected(&other)),
            }
        })
    }
}

impl Session for MachineSession {
    fn navigate<'a>(&'a mut self, url: &'a str) -> BoxFuture<'a, Result<Page, BrowserError>> {
        Box::pin(self.page_of(BrowserTask::Navigate {
            page: self.id(),
            url: url.to_owned(),
        }))
    }

    fn page(&mut self) -> BoxFuture<'_, Result<Page, BrowserError>> {
        Box::pin(self.page_of(BrowserTask::Page { page: self.id() }))
    }

    fn evaluates(&self) -> &dyn Evaluates {
        self
    }

    fn input(&mut self, input: Input) -> BoxFuture<'_, Result<bool, BrowserError>> {
        Box::pin(async move {
            let task = BrowserTask::Input {
                page: self.id(),
                input: input_of(input),
            };
            match self.ask(task).await? {
                BrowserAnswer::Input { done } => Ok(done),
                other => Err(unexpected(&other)),
            }
        })
    }

    fn dress(&mut self, who: &Who) {
        *self.dress.lock().unwrap_or_else(PoisonError::into_inner) = Some(who.clone());
    }

    fn leave(&mut self) {
        // Nothing waits for it: the run is over.
        self.dress
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        let machine = Arc::clone(&self.machine);
        let page = self.id();
        tokio::spawn(async move {
            let _ = ask(&machine, BrowserTask::Leave { page }).await;
        });
    }

    fn rest(&mut self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            let task = BrowserTask::Rest { page: self.id() };
            match self.ask(task).await {
                Ok(BrowserAnswer::Rest { told }) => told,
                _ => None,
            }
        })
    }

    fn follow(&mut self) -> BoxFuture<'_, Result<(), BrowserError>> {
        Box::pin(async move {
            let task = BrowserTask::Follow { page: self.id() };
            self.ask(task).await.map(drop)
        })
    }

    fn text(&mut self) -> BoxFuture<'_, Result<String, BrowserError>> {
        Box::pin(async move {
            let task = BrowserTask::Text { page: self.id() };
            match self.ask(task).await? {
                BrowserAnswer::Text { text } => Ok(text),
                other => Err(unexpected(&other)),
            }
        })
    }

    fn screenshot(&mut self) -> BoxFuture<'_, Result<Vec<u8>, BrowserError>> {
        Box::pin(self.bytes(BrowserTask::Screenshot { page: self.id() }))
    }

    fn pdf(&mut self) -> BoxFuture<'_, Result<Vec<u8>, BrowserError>> {
        Box::pin(self.bytes(BrowserTask::Pdf { page: self.id() }))
    }

    fn close(self: Box<Self>) -> BoxFuture<'static, ()> {
        let MachineSession { machine, page, .. } = *self;
        Box::pin(async move {
            let _ = ask(&machine, BrowserTask::Close { page }).await;
        })
    }
}

/// Sends one operation and reads its answer; a failure the worker answered is the error the
/// engine had.
async fn ask(machine: &HubMachine, task: BrowserTask) -> Result<BrowserAnswer, BrowserError> {
    let result = match machine
        .send(TaskSpec::Browser(task), OPERATION_TIMEOUT)
        .await
    {
        Some(Ok(result)) => result,
        Some(Err(error)) => return Err(dispatch_error(error)),
        None => return Err(BrowserError::Closed),
    };
    match result.browser {
        Some(BrowserAnswer::Failed { problem, message }) => Err(match problem {
            BrowserProblem::Launch => BrowserError::Launch(message),
            BrowserProblem::Blocked => BrowserError::Blocked(message),
            BrowserProblem::Refused => BrowserError::Refused(message),
            BrowserProblem::Network => BrowserError::Network(message),
            BrowserProblem::Unsupported => BrowserError::Unsupported(message),
            BrowserProblem::Closed => BrowserError::Closed,
        }),
        Some(answer) => Ok(answer),
        None if result.timed_out => Err(BrowserError::Network(
            "the page did not answer in time".to_owned(),
        )),
        None => Err(BrowserError::Launch(
            Some(result.stderr.trim())
                .filter(|why| !why.is_empty())
                .unwrap_or("the machine gave no answer")
                .to_owned(),
        )),
    }
}

/// A page on a machine that went away is gone with it: [`Sessions`] forgets it on `Closed`.
fn dispatch_error(error: DispatchError) -> BrowserError {
    match error {
        DispatchError::Offline => BrowserError::Launch("the machine is offline".to_owned()),
        DispatchError::Disconnected => BrowserError::Closed,
        DispatchError::TimedOut => {
            BrowserError::Network("the machine did not answer in time".to_owned())
        }
        other => BrowserError::Launch(other.to_string()),
    }
}

fn unexpected(answer: &BrowserAnswer) -> BrowserError {
    BrowserError::Launch(format!("the machine answered out of turn: {answer:?}"))
}

fn input_of(input: Input) -> BrowserInput {
    match input {
        Input::Click { x, y } => BrowserInput::Click { x, y },
        Input::Point { x, y, press } => BrowserInput::Point { x, y, press },
        Input::Text(text) => BrowserInput::Text { text },
        Input::Key(key) => BrowserInput::Key {
            key: match key {
                Key::Enter => BrowserKey::Enter,
                Key::Escape => BrowserKey::Escape,
                Key::Tab => BrowserKey::Tab,
                Key::Backspace => BrowserKey::Backspace,
                Key::Space => BrowserKey::Space,
                Key::Up => BrowserKey::Up,
                Key::Down => BrowserKey::Down,
                Key::Left => BrowserKey::Left,
                Key::Right => BrowserKey::Right,
            },
        },
    }
}
