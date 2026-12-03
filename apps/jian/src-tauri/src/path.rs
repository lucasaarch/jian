//! The PATH of the person's own shell. What opens an app from a desktop gives it the system's, which
//! has none of what they installed, and their agents' commands, `npx` and `git` would be looked for
//! there.

use std::io::{IsTerminal as _, Read as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

/// Where the last one is kept, in the app's data folder.
const KEPT: &str = "shell-path";
/// What stands around it in what the shell prints, which may greet the person too. It begins with
/// what no shell takes for the rest of the variable's name.
const MARK: &str = "%jian-path%";
/// How long the shell may take to say it. Only the first start waits.
const PATIENCE: Duration = Duration::from_secs(5);

/// Takes the PATH of the person's shell for this process: the one kept from the last start, so no
/// start waits for a shell, while what it is now is kept for the next. Called first thing in `main`,
/// before there is any other thread, so before Tauri: `app` is the app's identifier, and the folder
/// the one Tauri's `app_data_dir` gives for it.
pub fn take(app: &str) {
    // From a terminal it is theirs already, and asking a shell there would take the terminal.
    if std::io::stdin().is_terminal() || std::io::stdout().is_terminal() {
        return;
    }
    let Some(dirs) = directories::BaseDirs::new() else {
        return;
    };
    let file = dirs.data_dir().join(app).join(KEPT);
    let kept = std::fs::read_to_string(&file)
        .ok()
        .filter(|path| usable(path));
    let first = kept.is_none();
    if let Some(path) = kept.or_else(ask) {
        // SAFETY: nothing else runs yet, so nobody reads the environment while it changes.
        unsafe { std::env::set_var("PATH", &path) };
        if first {
            keep(&file, &path);
        }
    }
    if !first {
        std::thread::spawn(move || {
            if let Some(path) = ask() {
                keep(&file, &path);
            }
        });
    }
}

fn keep(file: &Path, path: &str) {
    if let Some(folder) = file.parent() {
        let _ = std::fs::create_dir_all(folder);
    }
    if let Err(error) = std::fs::write(file, path) {
        tracing::debug!(%error, "the shell's PATH was not kept");
    }
}

/// Asks the shell the person signs in with, as it is when they open a terminal.
fn ask() -> Option<String> {
    let shell = std::env::var_os("SHELL").map_or_else(
        || {
            PathBuf::from(if cfg!(target_os = "macos") {
                "/bin/zsh"
            } else {
                "/bin/bash"
            })
        },
        PathBuf::from,
    );
    say(&shell, PATIENCE)
}

fn say(shell: &Path, patience: Duration) -> Option<String> {
    use std::os::unix::process::CommandExt as _;

    let mut asked = Command::new(shell)
        .args(["-i", "-l", "-c"])
        .arg(format!("printf '%s' \"{MARK}$PATH{MARK}\""))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .ok()?;
    let mut out = asked.stdout.take()?;
    let (send, hear) = mpsc::channel();
    // In a thread of its own: what the shell started may hold the pipe after it is gone.
    std::thread::spawn(move || {
        let mut printed = Vec::new();
        let mut piece = [0; 4096];
        while let Ok(count @ 1..) = out.read(&mut piece) {
            printed.extend_from_slice(&piece[..count]);
            if let Some(path) = said(&String::from_utf8_lossy(&printed)) {
                let _ = send.send(path);
                return;
            }
        }
    });
    let path = hear.recv_timeout(patience).ok();
    let _ = asked.kill();
    let _ = asked.wait();
    path
}

/// The PATH in what a shell printed, once all of it is there.
fn said(printed: &str) -> Option<String> {
    let path = printed.split(MARK).nth(1)?;
    let whole = printed.matches(MARK).count() >= 2;
    (whole && usable(path)).then(|| path.to_owned())
}

fn usable(path: &str) -> bool {
    path.contains('/') && !path.contains(['\n', '\0'])
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt as _;

    use super::*;

    #[test]
    fn the_path_is_told_from_what_else_a_shell_prints() {
        let all = format!("Welcome!\n{MARK}/a:/b{MARK}\nbye");
        assert_eq!(said(&all).as_deref(), Some("/a:/b"));
        for part in ["", "Welcome!", "/a:/b"] {
            assert_eq!(said(part), None, "{part}");
        }
        // Read before it was all written, it would be another.
        assert_eq!(said(&format!("{MARK}/a:/b")), None);
        for bad in ["", "nothing", "/a\n/b"] {
            assert_eq!(said(&format!("{MARK}{bad}{MARK}")), None, "{bad}");
        }
    }

    fn shell(folder: &Path, script: &str) -> PathBuf {
        let file = folder.join("shell");
        std::fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        file
    }

    #[test]
    fn a_shell_is_asked_as_it_opens_and_one_that_hangs_is_left() {
        let folder = std::env::temp_dir().join(format!("jian-path-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        // What it starts in the background keeps the pipe open, and is not waited for.
        let talks = "echo hello; sleep 30 & PATH=/mine:/bin; export PATH; eval \"$4\"";
        let path = say(&shell(&folder, talks), Duration::from_secs(10));
        assert_eq!(path.as_deref(), Some("/mine:/bin"));
        let start = std::time::Instant::now();
        let none = say(&shell(&folder, "sleep 30"), Duration::from_millis(300));
        assert_eq!(none, None);
        assert!(start.elapsed() < Duration::from_secs(5));
        assert_eq!(say(&folder.join("no-shell"), PATIENCE), None);
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
