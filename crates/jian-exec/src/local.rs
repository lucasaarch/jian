//! The gateway's own machine as an [`Executor`]: a shell and a working folder per tenant and
//! agent, under one root (the data directory's `work`).
//!
//! The shell runs freely on the host (this is for a self-hosted or desktop install, where the
//! owner's machine is the agent's by choice); only its cwd is the agent's folder.
//!
//! On somebody's own computer ([`LocalExecutor::with_whole_computer`]) the file tools reach what
//! the shell does, save what the app keeps for itself: they are the better way to change a file, and
//! held back they only send the agent to the worse one.
//!
//! Elsewhere the file tools are confined to that folder: `..` is refused, and the real path (after links) must still be
//! inside it, so a link the agent made cannot lead a read or a write out. The check and the use
//! of a path are two steps, so a link swapped in between could still win; the shell has no such
//! confinement either, which is why the Cloud never turns this executor on.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_core::MAX_TOOL_RESULT_BYTES;
use jian_protocol::machine::{FilesAnswer, FilesOp};
use jian_remote::files::{
    FilesConfig, REFUSED_MESSAGE, SEARCH_TIMEOUT, answer, inside, is_refused, known_refused,
    real_location, refused_roots,
};
use jian_remote::process::run_bounded;
use jian_remote::shell::{child_env, home_dir};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use crate::{ExecError, Executor, Machine, Scope, ShellOutput};

/// Room kept below the result limit for the line that says output was cut.
const NOTICE_ROOM: usize = 64;
/// The largest file `read_file` returns, in bytes. The run cuts what it shows the model lower.
const READ_LIMIT: u64 = 1024 * 1024;

/// Runs a run's tools on this host, in `<root>/<tenant>/<agent>`.
#[derive(Clone, Debug)]
pub struct LocalExecutor {
    root: PathBuf,
    /// What the app keeps for itself, where the rest of the computer may be reached.
    own: Option<PathBuf>,
}

impl LocalExecutor {
    /// An executor whose folders live under `root`, which is made when first needed.
    #[must_use]
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            own: None,
        }
    }

    /// The same for somebody's own computer: the file tools reach all of it, save `own`, what the app keeps for itself, in which an agent has only its folder.
    #[must_use]
    pub fn with_whole_computer(mut self, own: impl Into<PathBuf>) -> Self {
        self.own = Some(own.into());
        self
    }
}

/// One path component of an id: ids come from the database and may be any text, a folder name
/// may not hold a separator or a dot dot.
fn folder_name(id: &str) -> Result<&str, ExecError> {
    let plain = !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if plain {
        Ok(id)
    } else {
        Err(ExecError::Failed(
            "this agent's working folder cannot be named".to_owned(),
        ))
    }
}

fn io_error(what: &str, error: &std::io::Error) -> ExecError {
    ExecError::Failed(format!("{what}: {error}"))
}

impl Executor for LocalExecutor {
    fn open<'a>(&'a self, scope: &'a Scope) -> BoxFuture<'a, Result<Box<dyn Machine>, ExecError>> {
        Box::pin(async move {
            let dir = self
                .root
                .join(folder_name(&scope.tenant)?)
                .join(folder_name(&scope.agent)?);
            tokio::fs::create_dir_all(&dir)
                .await
                .map_err(|e| io_error("cannot make the working folder", &e))?;
            // The real path, so a later check compares like with like.
            let dir = tokio::fs::canonicalize(&dir)
                .await
                .map_err(|e| io_error("cannot open the working folder", &e))?;
            let machine: Box<dyn Machine> = Box::new(LocalMachine {
                dir,
                refused: self.own.as_ref().map(|own| refused(own)),
            });
            Ok(machine)
        })
    }
}

struct LocalMachine {
    dir: PathBuf,
    /// Where the file tools do not go, when they go beyond `dir`.
    refused: Option<Vec<PathBuf>>,
}

/// What no file tool touches outside the agent's folder: `own`, and what Jian keeps elsewhere.
fn refused(own: &Path) -> Vec<PathBuf> {
    let mut all = known_refused();
    all.push(own.to_path_buf());
    if cfg!(target_os = "macos") {
        // Every file is also under the volume it is on, and neither spelling leads to the other.
        for root in refused_roots(&all) {
            all.push(PathBuf::from(format!("/System/Volumes/Data{root}")));
        }
    }
    all
}

/// A path as a shell would take it: one from `~` is in the person's home.
fn from_home(path: &str) -> PathBuf {
    match path.strip_prefix('~') {
        Some("") => home_dir(),
        Some(rest) if rest.starts_with(std::path::is_separator) => home_dir().join(&rest[1..]),
        _ => PathBuf::from(path),
    }
}

/// What a command printed, the last bytes up to a limit; the earlier ones are only counted. The
/// end is what is kept because that is where a build or a test says why it failed.
#[derive(Default)]
struct Capture {
    kept: Vec<u8>,
    total: usize,
}

impl Capture {
    const ROOM: usize = MAX_TOOL_RESULT_BYTES - NOTICE_ROOM;

    fn push(&mut self, bytes: &[u8]) {
        self.total += bytes.len();
        self.kept.extend_from_slice(bytes);
        // Trimmed in steps, not at every chunk, so a long output is not copied over and over.
        if self.kept.len() > 2 * Self::ROOM {
            self.kept.drain(..self.kept.len() - Self::ROOM);
        }
    }

    fn text(&self) -> String {
        let from = self.kept.len().saturating_sub(Self::ROOM);
        let tail = String::from_utf8_lossy(&self.kept[from..]);
        let left = self.total - (self.kept.len() - from);
        if left == 0 {
            return tail.into_owned();
        }
        let mut text = String::new();
        let _ = writeln!(text, "[output cut: the first {left} bytes were left out]");
        text.push_str(&tail);
        text
    }
}

fn shell_command(command: &str) -> Command {
    if cfg!(windows) {
        let mut shell = Command::new("powershell.exe");
        shell.args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            command,
        ]);
        shell
    } else {
        let mut shell = Command::new("/bin/sh");
        shell.args(["-c", command]);
        shell
    }
}

impl LocalMachine {
    /// The real path `path` leads to, if it stays in the folder. A path that does not exist yet
    /// (a file about to be written) is judged by its nearest parent that does.
    async fn within(&self, path: &str) -> Result<PathBuf, ExecError> {
        let outside = || {
            ExecError::Failed(format!(
                "{path} is outside this agent's working folder; use a path inside it"
            ))
        };
        let given = Path::new(path);
        if given.components().any(|c| c == Component::ParentDir) {
            return Err(outside());
        }
        let full = self.dir.join(given); // an absolute `given` replaces the folder
        if let Ok(real) = tokio::fs::canonicalize(&full).await {
            return if real.starts_with(&self.dir) {
                Ok(real)
            } else {
                Err(outside())
            };
        }
        // Not there: walk up to what is, then down again. Anything that exists on the way down
        // yet could not be resolved is a link to nowhere, and a write would follow it out.
        let mut nearest = full.as_path();
        let real = loop {
            if let Ok(real) = tokio::fs::canonicalize(nearest).await {
                break real;
            }
            nearest = nearest.parent().ok_or_else(outside)?;
        };
        if !real.starts_with(&self.dir) {
            return Err(outside());
        }
        let mut target = real;
        for part in full
            .strip_prefix(nearest)
            .unwrap_or(Path::new(""))
            .components()
        {
            target.push(part);
            if tokio::fs::symlink_metadata(&target).await.is_ok() {
                return Err(outside());
            }
        }
        Ok(target)
    }
}

/// A path as the worker's checks want it: Windows' `\\?\C:\` form (what canonicalizing gives)
/// is not an absolute path to them.
fn plain_path(real: &Path) -> String {
    let text = real.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned()
}

impl LocalMachine {
    /// Where `path` leads, when the file tools may go there.
    async fn place(&self, path: &str) -> Result<PathBuf, ExecError> {
        let Some(refused) = self.refused.clone() else {
            return self.within(path).await;
        };
        let given = self.dir.join(from_home(path));
        let dir = self.dir.clone();
        tokio::task::spawn_blocking(move || {
            let real = real_location(&given).map_err(|e| ExecError::Failed(e.message))?;
            // What is written there would be where the link leads, and that was not looked at.
            if std::fs::symlink_metadata(&real).is_ok_and(|meta| meta.is_symlink()) {
                return Err(ExecError::Failed("that link leads nowhere".to_owned()));
            }
            if !is_in(&real, &dir) && is_refused(&real, &refused_roots(&refused)) {
                return Err(ExecError::Failed(REFUSED_MESSAGE.to_owned()));
            }
            Ok(real)
        })
        .await
        .unwrap_or_else(|error| Err(ExecError::Failed(error.to_string())))
    }

    /// Puts every path of `op` through [`Self::place`]: the operation then names real paths the
    /// file code (the same the connected machines run) takes from there. What that code is to
    /// stay out of on its way: nothing in the agent's folder, which is in a place it would refuse.
    async fn confine(&self, op: &mut FilesOp) -> Result<FilesConfig, ExecError> {
        let mut beyond = false;
        for path in op.paths_mut() {
            let real = self.place(path).await?;
            beyond |= !is_in(&real, &self.dir);
            *path = plain_path(&real);
        }
        // An edit may name files on both sides, and goes to none but those.
        let walks = beyond && !matches!(op, FilesOp::Edit { .. });
        Ok(FilesConfig {
            refused: self.refused.clone().filter(|_| walks).unwrap_or_default(),
        })
    }
}

/// Whether a real path is `dir` or in it, however the system spells either.
fn is_in(real: &Path, dir: &Path) -> bool {
    inside(&plain_path(real), &plain_path(dir))
}

impl Machine for LocalMachine {
    fn files(&self, mut op: FilesOp) -> BoxFuture<'_, Result<FilesAnswer, ExecError>> {
        Box::pin(async move {
            let config = self.confine(&mut op).await?;
            Ok(answer(&op, &config, SEARCH_TIMEOUT).await)
        })
    }

    fn shell_with_env<'a>(
        &'a self,
        command: &'a str,
        env: &'a BTreeMap<String, String>,
        timeout_ms: u64,
    ) -> BoxFuture<'a, Result<ShellOutput, ExecError>> {
        Box::pin(async move {
            let mut shell = shell_command(command);
            shell.current_dir(&self.dir).stdin(Stdio::null());
            child_env(&mut shell);
            shell.envs(env);
            let mut printed = Capture::default();
            // Dropping this future drops the run, which stops the command's whole tree.
            let outcome = run_bounded(
                shell,
                Duration::from_millis(timeout_ms),
                &CancellationToken::new(),
                |_, bytes| printed.push(bytes),
            )
            .await;
            if let Some(error) = outcome.spawn_error {
                return Err(io_error("cannot start the shell", &error));
            }
            if outcome.timed_out {
                return Err(ExecError::TimedOut);
            }
            // A command that echoes what it was lent must not hand it to the model.
            let mut output = printed.text();
            for value in env.values().filter(|value| value.len() >= 4) {
                output = output.replace(value.as_str(), "[redacted]");
            }
            Ok(ShellOutput {
                output,
                exit_code: outcome.code,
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
            if program.is_empty() {
                return Err(ExecError::Failed("the process name is empty".to_owned()));
            }
            let mut command = Command::new(program);
            command.args(args).current_dir(&self.dir);
            child_env(&mut command);
            command.envs(env);
            let mut printed = Capture::default();
            let outcome = run_bounded(
                command,
                Duration::from_millis(timeout_ms),
                &CancellationToken::new(),
                |_, bytes| printed.push(bytes),
            )
            .await;
            if let Some(error) = outcome.spawn_error {
                return Err(io_error("cannot start the process", &error));
            }
            if outcome.timed_out {
                return Err(ExecError::TimedOut);
            }
            let mut output = printed.text();
            for value in env.values().filter(|value| value.len() >= 4) {
                output = output.replace(value.as_str(), "[redacted]");
            }
            Ok(ShellOutput {
                output,
                exit_code: outcome.code,
            })
        })
    }

    fn read_file<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<String, ExecError>> {
        Box::pin(async move {
            let real = self.place(path).await?;
            let meta = tokio::fs::metadata(&real)
                .await
                .map_err(|e| io_error(&format!("cannot read {path}"), &e))?;
            if !meta.is_file() {
                return Err(ExecError::Failed(format!("{path} is not a file")));
            }
            if meta.len() > READ_LIMIT {
                return Err(ExecError::Failed(format!(
                    "{path} is larger than {READ_LIMIT} bytes; read part of it with the shell"
                )));
            }
            let bytes = tokio::fs::read(&real)
                .await
                .map_err(|e| io_error(&format!("cannot read {path}"), &e))?;
            String::from_utf8(bytes)
                .map_err(|_| ExecError::Failed(format!("{path} is not a text file")))
        })
    }

    fn write_file<'a>(
        &'a self,
        path: &'a str,
        content: &'a str,
    ) -> BoxFuture<'a, Result<(), ExecError>> {
        Box::pin(async move {
            let real = self.place(path).await?;
            if let Some(parent) = real.parent() {
                tokio::fs::create_dir_all(parent)
                    .await
                    .map_err(|e| io_error(&format!("cannot write {path}"), &e))?;
            }
            tokio::fs::write(&real, content)
                .await
                .map_err(|e| io_error(&format!("cannot write {path}"), &e))
        })
    }
}
