//! This computer as a machine of the home the app is signed in to: the panel issues its `jrm_`
//! token over its own socket, the host keeps it in the keychain and runs the Jian Remote worker on
//! it, so an agent of that home can use this computer. No Tauri here, so it is tested on its own;
//! `machine_commands` is the panel's side.

mod awake;
#[cfg(test)]
mod tests;

use std::any::Any;
use std::fmt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use jian_remote::computer::{ComputerSession, HelperCommand};
use jian_remote::files::FilesConfig;
use jian_remote::log::Logger;
use jian_remote::state::StateFile;
use jian_remote::transport::{ConnectError, ConnectFuture, Transport};
use jian_remote::worker::{Timings, Worker, WorkerConfig};
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::session::Store;

/// The keychain entry of this computer's machine token, beside the panel's session.
pub const ENTRY: &str = "machine";

/// What the keychain keeps for this computer: the gateway whose machine it is, and its token.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MachineToken {
    pub gateway_url: String,
    pub machine_id: String,
    pub token: String,
}

// The token never reaches a log through `{:?}`.
impl fmt::Debug for MachineToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MachineToken")
            .field("gateway_url", &self.gateway_url)
            .field("machine_id", &self.machine_id)
            .finish_non_exhaustive()
    }
}

/// What this computer is to the home, as the panel is told.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Standing {
    /// The worker runs as this machine.
    Running { machine_id: String },
    /// No token for this gateway: the panel issues a machine called `name` and hands its token
    /// over.
    Register { name: String },
    /// Not a machine: the gateway refused a new token as well, or a transport could not be made.
    Off,
}

/// Opens connections to `gateway_url` with `token`.
pub type Connect = Box<dyn Fn(&str, &str) -> Result<Box<dyn Transport>, String> + Send + Sync>;
/// Takes the wake lock; dropping what it gives lets the computer sleep. Taken and dropped on the
/// thread of [`awake`].
pub type Lock = Arc<dyn Fn() -> Option<Box<dyn Any>> + Send + Sync>;

/// What the machine needs from the app.
pub struct Setup {
    /// The app's data folder: the worker's state and log go in `machine/` there.
    pub folder: PathBuf,
    pub version: String,
    /// The app started as the Computer Use helper.
    pub helper: Option<HelperCommand>,
    /// The integrated browser, whose pages the person sees: a remote agent's `browser_*` tools
    /// drive it through the worker, so its pages are the panel's.
    pub browser: Option<Arc<dyn jian_browser::Browser>>,
    pub timings: Timings,
    pub connect: Connect,
    pub lock: Lock,
    /// Called with each worker's screen and what stops that worker, for the key that takes the
    /// computer back.
    pub screen: Box<dyn Fn(Arc<ComputerSession>, CancellationToken) + Send + Sync>,
    /// Told when the gateway refused the token, for the panel to act on.
    pub changed: Box<dyn Fn(&Standing) + Send + Sync>,
}

/// The worker that runs, if any.
struct Live {
    token: MachineToken,
    stop: CancellationToken,
}

struct Shared {
    tokens: Store<MachineToken>,
    setup: Setup,
    live: Mutex<Option<Live>>,
    /// The gateway refused a token and the panel was asked for a new one. Refused again before
    /// any connection, the app stops asking rather than issue machines in a loop.
    asked_again: AtomicBool,
}

#[derive(Clone)]
pub struct Machine(Arc<Shared>);

impl Machine {
    pub fn new(tokens: Store<MachineToken>, setup: Setup) -> Self {
        Self(Arc::new(Shared {
            tokens,
            setup,
            live: Mutex::default(),
            asked_again: AtomicBool::new(false),
        }))
    }

    fn live(&self) -> MutexGuard<'_, Option<Live>> {
        self.0.live.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The panel has a session on `gateway_url`: runs as the machine kept for it, or asks for one.
    /// Again on every start of the panel's session, so it does nothing to a worker that runs.
    pub fn start(&self, gateway_url: &str) -> Standing {
        match self.0.tokens.current() {
            Some(kept) if kept.gateway_url == gateway_url => self.run(&kept),
            _ => {
                self.stop();
                Standing::Register {
                    name: jian_remote::system::hostname(),
                }
            }
        }
    }

    /// The token the panel was issued: kept, and run as from now on.
    pub fn set(&self, token: &MachineToken) -> Standing {
        self.0.tokens.set(token);
        self.run(token)
    }

    /// Stops the worker and keeps the token, for the app quitting.
    pub fn stop(&self) {
        if let Some(live) = self.live().take() {
            live.stop.cancel();
        }
    }

    /// The person signs out: the worker stops, its token is forgotten, and the machine the panel
    /// is to revoke while its credential still works is answered.
    pub fn sign_out(&self) -> Option<String> {
        self.stop();
        let kept = self.0.tokens.current();
        self.0.tokens.clear();
        self.0.asked_again.store(false, Ordering::SeqCst);
        kept.map(|kept| kept.machine_id)
    }

    fn run(&self, token: &MachineToken) -> Standing {
        let mut live = self.live();
        let running = Standing::Running {
            machine_id: token.machine_id.clone(),
        };
        if live.as_ref().is_some_and(|live| live.token == *token) {
            return running;
        }
        if let Some(old) = live.take() {
            old.stop.cancel();
        }
        let setup = &self.0.setup;
        let transport = match (setup.connect)(&token.gateway_url, &token.token) {
            Ok(transport) => transport,
            Err(error) => {
                tracing::warn!(%error, "this computer cannot connect as a machine");
                return Standing::Off;
            }
        };
        let stop = CancellationToken::new();
        let folder = setup.folder.join("machine");
        let state = StateFile::new(Some(folder.join("state.json")), &setup.version);
        state.update(|state| state.gateway = Some(token.gateway_url.clone()));
        let mut files = FilesConfig::default();
        files.refused.push(folder.clone());
        let watched = Watched {
            inner: transport,
            machine: self.clone(),
            stop: stop.clone(),
        };
        let worker = Worker::new(
            Box::new(watched),
            WorkerConfig {
                version: setup.version.clone(),
                files,
                helper: setup.helper.clone(),
                // It updates with the app.
                update: None,
                state,
                log: Arc::new(Logger::new(folder.join("worker.log"))),
                timings: setup.timings.clone(),
                browser: setup.browser.clone(),
            },
        );
        awake::start(worker.busy(), stop.clone(), setup.lock.clone());
        (setup.screen)(worker.computer(), stop.clone());
        tokio::spawn(worker.run(stop.clone()));
        *live = Some(Live {
            token: token.clone(),
            stop,
        });
        running
    }

    /// The gateway does not know the token of the worker `stop` ends: revoked, or its machine
    /// deleted. The worker stops and the token goes; the panel is asked once for a new one.
    fn refused(&self, stop: &CancellationToken) {
        let standing = {
            let mut live = self.live();
            // A worker stopped already was signed out or replaced: its refusal says nothing.
            if stop.is_cancelled() {
                return;
            }
            stop.cancel();
            *live = None;
            self.0.tokens.clear();
            if self.0.asked_again.swap(true, Ordering::SeqCst) {
                Standing::Off
            } else {
                Standing::Register {
                    name: jian_remote::system::hostname(),
                }
            }
        };
        tracing::warn!(
            ?standing,
            "the gateway refused this computer's machine token"
        );
        (self.0.setup.changed)(&standing);
    }
}

/// The worker's transport, watched for the gateway refusing the token.
struct Watched {
    inner: Box<dyn Transport>,
    machine: Machine,
    stop: CancellationToken,
}

impl Transport for Watched {
    fn connect(&self) -> ConnectFuture<'_> {
        Box::pin(async move {
            let connected = self.inner.connect().await;
            match &connected {
                Ok(_) => self.machine.0.asked_again.store(false, Ordering::SeqCst),
                Err(ConnectError::Unauthorized) => self.machine.refused(&self.stop),
                Err(_) => {}
            }
            connected
        })
    }
}
