//! One connected machine, as the executor reaches it.

use std::collections::BTreeMap;
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_exec::{ExecError, ShellOutput};
use jian_protocol::machine::{
    ComputerTask, FILES_MAX_READ_BYTES, FilesAnswer, FilesDone, FilesOp, FilesProblem, ProcessTask,
    ShellTask, TaskResult, TaskSpec,
};
use jian_store::{MachineId, TenantId};
use tokio::sync::OnceCell;
use tokio_util::sync::CancellationToken;

use crate::{DispatchError, MachineHub};

use super::FILES_TIMEOUT;
/// One connected machine of one tenant.
pub(crate) struct HubMachine {
    pub(super) hub: MachineHub,
    pub(super) tenant: TenantId,
    pub(super) machine: MachineId,
    /// The folder the machine's shell starts in, where a relative path of the agent's leads.
    pub(super) home: OnceCell<String>,
}

pub(super) fn is_absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    path.starts_with('/')
        || (bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'/' | b'\\'))
}

pub(super) fn dispatch_error(error: DispatchError) -> ExecError {
    match error {
        DispatchError::Offline => ExecError::Unavailable("the machine is offline".to_owned()),
        DispatchError::TimedOut => ExecError::TimedOut,
        DispatchError::Disconnected => ExecError::Failed(
            "the machine disconnected before it answered; the call may have run".to_owned(),
        ),
        other => ExecError::Failed(other.to_string()),
    }
}

impl HubMachine {
    pub(crate) fn new(hub: MachineHub, tenant: TenantId, machine: MachineId) -> Self {
        Self {
            hub,
            tenant,
            machine,
            home: OnceCell::new(),
        }
    }

    /// One computer action on the machine's screen. The hub sends it only to a worker that
    /// advertised a screen.
    pub(crate) async fn computer(
        &self,
        task: ComputerTask,
        timeout: Duration,
    ) -> Result<TaskResult, ExecError> {
        self.run(TaskSpec::Computer(task), timeout).await
    }

    pub(super) async fn run(
        &self,
        spec: TaskSpec,
        timeout: Duration,
    ) -> Result<TaskResult, ExecError> {
        match self.send(spec, timeout).await {
            Some(result) => result.map_err(dispatch_error),
            None => Err(ExecError::Failed("the call was interrupted".to_owned())),
        }
    }

    /// Sends `spec` and waits; `None` when the wait itself was interrupted. The dispatch runs in
    /// a task of its own so that dropping this future (a stopped run) cancels the token and the
    /// worker is told to stop the task; a dropped dispatch would never get to say it.
    pub(super) async fn send(
        &self,
        spec: TaskSpec,
        timeout: Duration,
    ) -> Option<Result<TaskResult, DispatchError>> {
        let cancel = CancellationToken::new();
        let _stop = cancel.clone().drop_guard();
        let (hub, tenant, machine) = (self.hub.clone(), self.tenant.clone(), self.machine.clone());
        let sent = tokio::spawn(async move {
            hub.dispatch(&tenant, &machine, spec, timeout, &cancel)
                .await
        });
        sent.await.ok()
    }

    /// Where the shell starts: the file operations of the worker take absolute paths only, and
    /// the agent writes relative ones as it does on the gateway's machine. The last line of
    /// `pwd` is the folder in a POSIX shell and in PowerShell alike (which prints a table). Asked
    /// once per connection of the machine, and kept for the run that asked.
    pub(super) async fn home(&self) -> Result<&str, ExecError> {
        let home = self
            .home
            .get_or_try_init(|| async {
                let asked = self.hub.home(&self.tenant, &self.machine);
                if let Some((_, Some(home))) = asked {
                    return Ok(home);
                }
                let spec = TaskSpec::Shell(ShellTask {
                    command: "pwd".to_owned(),
                    cwd: None,
                    env: BTreeMap::default(),
                });
                let result = self.run(spec, Duration::from_secs(10)).await?;
                let home = result
                    .stdout
                    .lines()
                    .map(str::trim)
                    .rfind(|line| is_absolute(line))
                    .map(str::to_owned)
                    .ok_or_else(|| {
                        ExecError::Failed("cannot tell the machine's working folder".to_owned())
                    })?;
                if let Some((conn, _)) = asked {
                    self.hub.keep_home(&self.tenant, &self.machine, conn, &home);
                }
                Ok(home)
            })
            .await?;
        Ok(home.as_str())
    }

    pub(super) async fn resolve(&self, path: &str) -> Result<String, ExecError> {
        if is_absolute(path) {
            return Ok(path.to_owned());
        }
        let home = self.home().await?.trim_end_matches(['/', '\\']);
        Ok(format!("{home}/{}", path.trim_start_matches("./")))
    }

    pub(super) async fn files(&self, op: FilesOp) -> Result<FilesDone, ExecError> {
        match self.answer(op).await? {
            FilesAnswer::Done(done) => Ok(done),
            FilesAnswer::Failed(failed) => Err(ExecError::Failed(failed.message)),
        }
    }

    pub(super) async fn answer(&self, mut op: FilesOp) -> Result<FilesAnswer, ExecError> {
        for path in op.paths_mut() {
            *path = self.resolve(path).await?;
        }
        let result = self.run(TaskSpec::Files(op), FILES_TIMEOUT).await?;
        result.files.ok_or_else(|| {
            let why = result.stderr.trim();
            ExecError::Failed(if why.is_empty() {
                "the machine gave no answer to the file operation".to_owned()
            } else {
                why.to_owned()
            })
        })
    }
}

impl jian_exec::Machine for HubMachine {
    fn prepare_plugin(
        &self,
        task: jian_protocol::machine::PluginPackageTask,
    ) -> BoxFuture<'_, Result<(), ExecError>> {
        Box::pin(async move {
            let result = self
                .run(TaskSpec::PluginPackage(task), Duration::from_secs(45))
                .await?;
            if result.exit_code == Some(0) {
                Ok(())
            } else {
                Err(ExecError::Failed(result.stderr))
            }
        })
    }

    fn counts(&self) -> bool {
        false
    }

    fn files(&self, op: FilesOp) -> BoxFuture<'_, Result<FilesAnswer, ExecError>> {
        Box::pin(self.answer(op))
    }

    fn shell_with_env<'a>(
        &'a self,
        command: &'a str,
        env: &'a BTreeMap<String, String>,
        timeout_ms: u64,
    ) -> BoxFuture<'a, Result<ShellOutput, ExecError>> {
        Box::pin(async move {
            // The worker sets `env` for this command alone and masks its values in the answer.
            let spec = TaskSpec::Shell(ShellTask {
                command: command.to_owned(),
                cwd: None,
                env: env.clone(),
            });
            let result = self.run(spec, Duration::from_millis(timeout_ms)).await?;
            if result.timed_out {
                return Err(ExecError::TimedOut);
            }
            if result.cancelled {
                return Err(ExecError::Failed("the command was cancelled".to_owned()));
            }
            Ok(ShellOutput {
                output: format!("{}{}", result.stdout, result.stderr),
                exit_code: result.exit_code,
            })
        })
    }

    fn process<'a>(
        &'a self,
        program: &'a str,
        args: &'a [String],
        env: &'a BTreeMap<String, String>,
        timeout_ms: u64,
    ) -> BoxFuture<'a, Result<ShellOutput, ExecError>> {
        Box::pin(async move {
            let task = ProcessTask {
                program: program.to_owned(),
                args: args.to_vec(),
                cwd: None,
                env: env.clone(),
            };
            let result = self
                .run(TaskSpec::Process(task), Duration::from_millis(timeout_ms))
                .await?;
            if result.timed_out {
                return Err(ExecError::TimedOut);
            }
            if result.cancelled {
                return Err(ExecError::Failed("the process was cancelled".to_owned()));
            }
            Ok(ShellOutput {
                output: format!("{}{}", result.stdout, result.stderr),
                exit_code: result.exit_code,
            })
        })
    }

    fn read_file<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<String, ExecError>> {
        Box::pin(async move {
            let op = FilesOp::Read {
                path: path.to_owned(),
                max_bytes: FILES_MAX_READ_BYTES,
                from_line: None,
                max_lines: None,
            };
            match self.files(op).await? {
                FilesDone::Read { text, .. } => Ok(text),
                _ => Err(ExecError::Failed(
                    "the machine answered another operation".to_owned(),
                )),
            }
        })
    }

    fn write_file<'a>(
        &'a self,
        path: &'a str,
        content: &'a str,
    ) -> BoxFuture<'a, Result<(), ExecError>> {
        Box::pin(async move {
            // The protocol replaces a file only when the writer says which version it read; a
            // file that is not there yet is written with no version.
            let read = FilesOp::Read {
                path: path.to_owned(),
                max_bytes: FILES_MAX_READ_BYTES,
                from_line: None,
                max_lines: None,
            };
            let expected_mtime_ms = match self.answer(read).await? {
                FilesAnswer::Done(FilesDone::Read { mtime_ms, .. }) => Some(mtime_ms),
                FilesAnswer::Failed(f) if f.problem == FilesProblem::Missing => None,
                FilesAnswer::Failed(f) => return Err(ExecError::Failed(f.message)),
                FilesAnswer::Done(_) => {
                    return Err(ExecError::Failed(
                        "the machine answered another operation".to_owned(),
                    ));
                }
            };
            let write = FilesOp::Write {
                path: path.to_owned(),
                content: content.to_owned(),
                expected_mtime_ms,
            };
            self.files(write).await.map(|_| ())
        })
    }
}
