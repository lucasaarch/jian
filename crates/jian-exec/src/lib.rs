//! Shell, files and sandboxes behind one `Executor` trait, so execution can leave the gateway.
//!
//! The same call runs on the gateway's own machine, in a sandbox, or on a connected machine
//! through `jian-remote`'s protocol (`jian-protocol`). It decides where a command runs, not
//! whether the agent may run it, and it knows nothing about turns or models. `jian-runtime` calls
//! it.
//!
//! A run starts light, with no machine. The first tool that needs one asks the [`Executor`] to
//! [`open`](Executor::open) a [`Machine`] for the run; the machine is then used for the rest of
//! the run and dropped with it. Dropping a call's future cancels it: an implementation must not
//! leave work running behind a dropped call.

mod local;

use std::collections::BTreeMap;

use futures_util::future::BoxFuture;
use jian_protocol::machine::{FilesAnswer, FilesDone, FilesOp};

pub use local::LocalExecutor;

/// Why a call to a machine failed.
#[derive(Debug, thiserror::Error)]
pub enum ExecError {
    /// There is no machine to run on.
    #[error("no machine is available: {0}")]
    Unavailable(String),
    /// The call ran past its time.
    #[error("the call ran past its time limit")]
    TimedOut,
    /// The machine refused or failed the call, in its own words.
    #[error("{0}")]
    Failed(String),
}

/// Whose run wants a machine: what an implementation needs to pick one and to keep tenants apart.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Scope {
    /// The tenant's id.
    pub tenant: String,
    /// The agent that runs.
    pub agent: String,
    /// The run.
    pub run: String,
    /// The conversation it runs in, which says where it works.
    pub thread: String,
}

/// What a command printed and how it ended.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShellOutput {
    /// Standard output and standard error, in the order they came.
    pub output: String,
    /// The exit code; `None` when a signal ended it.
    pub exit_code: Option<i32>,
}

/// What the gateway's own machine is called among the places a run may work on.
pub const GATEWAY: &str = "gateway";

/// What kind of place a run may work on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlaceKind {
    /// The gateway's own machine, which is the computer in front of the person.
    Computer,
    /// The gateway's own machine, somewhere on the network.
    Cloud,
    /// A machine connected to the gateway.
    Connected,
}

impl PlaceKind {
    /// As it is told to the panel.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Computer => "computer",
            Self::Cloud => "cloud",
            Self::Connected => "connected",
        }
    }
}

/// A place a run may work on now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    /// [`GATEWAY`], or a connected machine's id.
    pub id: String,
    /// What people call it.
    pub name: String,
    /// What it is.
    pub kind: PlaceKind,
    /// `macos`, `linux` or `windows`, when it is known.
    pub os: Option<String>,
    /// The run works here.
    pub current: bool,
}

/// Where a run's tools execute. It wakes a machine only when asked, and one per run unless the run
/// moves to another.
pub trait Executor: Send + Sync {
    /// Whether there is more than one machine the run could be told to work on, on or not.
    fn several<'a>(&'a self, _scope: &'a Scope) -> BoxFuture<'a, bool> {
        Box::pin(std::future::ready(false))
    }

    /// The places the run may work on now.
    fn places<'a>(&'a self, _scope: &'a Scope) -> BoxFuture<'a, Vec<Place>> {
        Box::pin(std::future::ready(Vec::new()))
    }

    /// Has the run's conversation work on the place `id`, from the next [`open`](Executor::open).
    fn use_place<'a>(
        &'a self,
        _scope: &'a Scope,
        _id: &'a str,
    ) -> BoxFuture<'a, Result<(), ExecError>> {
        Box::pin(std::future::ready(Err(ExecError::Unavailable(
            "there is no other machine".to_owned(),
        ))))
    }

    /// Wakes a machine for the run in `scope`.
    fn open<'a>(&'a self, scope: &'a Scope) -> BoxFuture<'a, Result<Box<dyn Machine>, ExecError>>;
}

/// A machine awake for one run.
pub trait Machine: Send + Sync {
    /// Prepare a pinned marketplace package, when this machine supports plugin packages.
    fn prepare_plugin(
        &self,
        _task: jian_protocol::machine::PluginPackageTask,
    ) -> BoxFuture<'_, Result<(), ExecError>> {
        Box::pin(std::future::ready(Err(ExecError::Unavailable(
            "this machine cannot prepare marketplace plugins".to_owned(),
        ))))
    }

    /// Whether the time it is awake counts toward the month's machine minutes. The gateway's own
    /// machine does; one connected through Jian Remote is the person's, and says it does not.
    fn counts(&self) -> bool {
        true
    }

    /// Runs `command` in a shell, for at most `timeout_ms`.
    fn shell<'a>(
        &'a self,
        command: &'a str,
        timeout_ms: u64,
    ) -> BoxFuture<'a, Result<ShellOutput, ExecError>> {
        // A borrowed map must outlive the call, so the empty one is a static.
        static NO_ENV: BTreeMap<String, String> = BTreeMap::new();
        self.shell_with_env(command, &NO_ENV, timeout_ms)
    }

    /// The same, with `env` set for this command alone. It is how a credential reaches a command
    /// without being in its text: an argument sits on the machine's process list, an environment
    /// variable does not. The machine masks the values in what it sends back; a caller still
    /// never prints them.
    fn shell_with_env<'a>(
        &'a self,
        command: &'a str,
        env: &'a BTreeMap<String, String>,
        timeout_ms: u64,
    ) -> BoxFuture<'a, Result<ShellOutput, ExecError>>;

    /// Runs a program with each argument passed literally, without a shell.
    fn process<'a>(
        &'a self,
        _program: &'a str,
        _args: &'a [String],
        _env: &'a BTreeMap<String, String>,
        _timeout_ms: u64,
    ) -> BoxFuture<'a, Result<ShellOutput, ExecError>> {
        Box::pin(std::future::ready(Err(ExecError::Unavailable(
            "this machine cannot run structured processes".to_owned(),
        ))))
    }

    /// One file operation (read a range, list, find, search, edit, write), run on the machine
    /// itself: nothing is downloaded to be changed and uploaded again. Paths are the agent's:
    /// relative ones start in the machine's working folder. A machine that cannot do the
    /// operation answers with a failure, not an error.
    fn files(&self, op: FilesOp) -> BoxFuture<'_, Result<FilesAnswer, ExecError>>;

    /// The text of the file at `path`.
    fn read_file<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<String, ExecError>>;

    /// Writes `content` to `path`, replacing the file.
    fn write_file<'a>(
        &'a self,
        path: &'a str,
        content: &'a str,
    ) -> BoxFuture<'a, Result<(), ExecError>>;
}

/// Runs a file operation and turns a refusal into the error the agent reads.
pub async fn files_done(machine: &dyn Machine, op: FilesOp) -> Result<FilesDone, ExecError> {
    match machine.files(op).await? {
        FilesAnswer::Done(done) => Ok(done),
        FilesAnswer::Failed(failed) => Err(ExecError::Failed(failed.message)),
    }
}

/// An [`Executor`] with no machine behind it: every `open` is [`ExecError::Unavailable`]. For
/// tests and tools that must not touch a machine; the gateway's real one chooses per agent.
#[derive(Clone, Copy, Debug, Default)]
pub struct NoMachine;

impl Executor for NoMachine {
    fn open<'a>(&'a self, _scope: &'a Scope) -> BoxFuture<'a, Result<Box<dyn Machine>, ExecError>> {
        Box::pin(std::future::ready(Err(ExecError::Unavailable(
            "this workspace has no machine connected".to_owned(),
        ))))
    }
}
