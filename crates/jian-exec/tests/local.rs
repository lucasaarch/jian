//! The gateway's own machine: what runs, what is cut, and what the file tools may touch.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::time::{Duration, Instant};

use jian_core::MAX_TOOL_RESULT_BYTES;
use jian_exec::{ExecError, Executor, LocalExecutor, Machine, Scope, files_done};
use jian_protocol::machine::{FileEdit, FilesDone, FilesOp, Replacement, SearchOutput};

fn scope(tenant: &str, agent: &str) -> Scope {
    Scope {
        tenant: tenant.to_owned(),
        agent: agent.to_owned(),
        run: "r1".to_owned(),
        thread: "thr_test".to_owned(),
        confined: false,
    }
}

async fn open(root: &tempfile::TempDir, tenant: &str, agent: &str) -> Box<dyn Machine> {
    LocalExecutor::new(root.path())
        .open(&scope(tenant, agent))
        .await
        .unwrap()
}

const SLEEP: &str = if cfg!(windows) {
    "Start-Sleep -Seconds 20"
} else {
    "sleep 20"
};
/// How long a command that should end at once may take, in milliseconds. A cold PowerShell on a
/// busy Windows runner took over 10 s twice (CI, 27 Nov); this is a ceiling, not the expected time.
const ROOMY_MS: u64 = 60_000;

const BIG: &str = if cfg!(windows) {
    "Write-Output ('x' * 100000)"
} else {
    "head -c 100000 /dev/zero | tr '\\0' x"
};

#[tokio::test]
async fn a_shell_command_runs_and_its_exit_code_comes_back() {
    let root = tempfile::tempdir().unwrap();
    let machine = open(&root, "a", "bot").await;
    let done = machine.shell("echo hello", ROOMY_MS).await.unwrap();
    assert_eq!(done.exit_code, Some(0));
    assert!(done.output.contains("hello"));
    let failed = machine.shell("exit 3", ROOMY_MS).await.unwrap();
    assert_eq!(failed.exit_code, Some(3));
}

#[tokio::test]
async fn a_command_past_its_time_is_stopped() {
    let root = tempfile::tempdir().unwrap();
    let machine = open(&root, "a", "bot").await;
    let started = Instant::now();
    let error = machine.shell(SLEEP, 300).await.unwrap_err();
    assert!(matches!(error, ExecError::TimedOut), "{error:?}");
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[tokio::test]
async fn big_output_is_cut_and_says_so() {
    let root = tempfile::tempdir().unwrap();
    let machine = open(&root, "a", "bot").await;
    let done = machine.shell(BIG, ROOMY_MS).await.unwrap();
    assert!(done.output.len() <= MAX_TOOL_RESULT_BYTES);
    assert!(done.output.contains("output cut"), "{}", done.output);
}

#[tokio::test]
async fn files_are_the_agents_own_folder_and_nothing_else() {
    let root = tempfile::tempdir().unwrap();
    let machine = open(&root, "a", "bot").await;
    machine.write_file("notes/today.txt", "hi").await.unwrap();
    assert_eq!(machine.read_file("notes/today.txt").await.unwrap(), "hi");

    let outside = root.path().join("secret.txt");
    std::fs::write(&outside, "no").unwrap();
    for path in [
        outside.to_str().unwrap(),
        "../../secret.txt",
        "notes/../../../secret.txt",
    ] {
        let read = machine.read_file(path).await.unwrap_err();
        assert!(read.to_string().contains("outside"), "{path}: {read}");
        let write = machine.write_file(path, "x").await.unwrap_err();
        assert!(write.to_string().contains("outside"), "{path}: {write}");
    }
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "no");
}

#[tokio::test]
async fn another_agent_or_tenant_has_a_folder_of_its_own() {
    let root = tempfile::tempdir().unwrap();
    open(&root, "a", "bot")
        .await
        .write_file("mine.txt", "a")
        .await
        .unwrap();
    for (tenant, agent) in [("a", "other"), ("b", "bot")] {
        let machine = open(&root, tenant, agent).await;
        assert!(machine.read_file("mine.txt").await.is_err());
    }
    let hostile = LocalExecutor::new(root.path())
        .open(&scope("a", "../bot"))
        .await;
    assert!(hostile.is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn the_shell_starts_in_the_agents_folder_and_a_link_does_not_lead_out() {
    let root = tempfile::tempdir().unwrap();
    let machine = open(&root, "a", "bot").await;
    machine.write_file("here.txt", "x").await.unwrap();
    let listed = machine.shell("ls", ROOMY_MS).await.unwrap();
    assert!(listed.output.contains("here.txt"));

    let outside = root.path().join("secret.txt");
    std::fs::write(&outside, "no").unwrap();
    let made = machine
        .shell(
            &format!(
                "ln -s {} leak; ln -s {}/nowhere dangling; ln -s {} lane",
                outside.display(),
                root.path().display(),
                root.path().display()
            ),
            ROOMY_MS,
        )
        .await
        .unwrap();
    assert_eq!(made.exit_code, Some(0));
    for path in ["leak", "lane/secret.txt", "dangling"] {
        assert!(machine.read_file(path).await.is_err(), "{path}");
        let write = machine.write_file(path, "x").await.unwrap_err();
        assert!(write.to_string().contains("outside"), "{path}: {write}");
    }
    assert!(!root.path().join("nowhere").exists());
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "no");
}

/// Somebody's computer: the app's own data with the agents' folders in it, and a project beside it.
struct Computer {
    base: tempfile::TempDir,
}

impl Computer {
    fn new() -> Self {
        let base = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(base.path().join("data/work")).unwrap();
        std::fs::write(base.path().join("data/owner.token"), "hidden words").unwrap();
        std::fs::create_dir_all(base.path().join("project/src")).unwrap();
        std::fs::write(base.path().join("project/src/a.txt"), "plain words\n").unwrap();
        Self { base }
    }

    fn path(&self, inner: &str) -> String {
        self.base.path().join(inner).to_string_lossy().into_owned()
    }

    async fn open(&self, agent: &str, confined: bool) -> Box<dyn Machine> {
        LocalExecutor::new(self.base.path().join("data/work"))
            .with_whole_computer(self.base.path().join("data"))
            .open(&Scope {
                confined,
                ..scope("a", agent)
            })
            .await
            .unwrap()
    }
}

fn read(path: &str) -> FilesOp {
    FilesOp::Read {
        path: path.to_owned(),
        max_bytes: 10_000,
        from_line: None,
        max_lines: None,
    }
}

fn search(path: &str) -> FilesOp {
    FilesOp::Search {
        path: path.to_owned(),
        pattern: "words".to_owned(),
        glob: None,
        ignore_case: false,
        context_lines: 0,
        output: SearchOutput::Content,
        limit: 100,
    }
}

fn edit(path: &str) -> FilesOp {
    FilesOp::Edit {
        files: vec![FileEdit {
            path: path.to_owned(),
            expected_mtime_ms: None,
            create: None,
            replacements: vec![Replacement {
                old: "words".to_owned(),
                new: "changed".to_owned(),
                replace_all: false,
            }],
        }],
    }
}

#[tokio::test]
async fn on_somebodys_computer_the_file_tools_reach_what_the_shell_does() {
    let computer = Computer::new();
    let machine = computer.open("bot", false).await;
    let there = computer.path("project/src/a.txt");
    for path in [there.as_str(), "../../../../project/src/a.txt"] {
        assert_eq!(machine.read_file(path).await.unwrap(), "plain words\n");
        files_done(machine.as_ref(), read(path)).await.unwrap();
    }
    let found = files_done(machine.as_ref(), search(&computer.path("project")));
    let FilesDone::Search { matches, .. } = found.await.unwrap() else {
        panic!("another answer")
    };
    assert_eq!(matches.len(), 1, "{matches:?}");
    files_done(machine.as_ref(), edit(&there)).await.unwrap();
    assert_eq!(std::fs::read_to_string(&there).unwrap(), "plain changed\n");
    let new = computer.path("project/new/b.txt");
    machine.write_file(&new, "x").await.unwrap();
    assert_eq!(std::fs::read_to_string(&new).unwrap(), "x");
    let home = FilesOp::List {
        path: "~".to_owned(),
        limit: 1,
    };
    files_done(machine.as_ref(), home).await.unwrap();
}

/// What the app keeps is not an agent's to read or change, however it is reached.
#[tokio::test]
async fn on_somebodys_computer_the_apps_own_data_is_out_of_reach() {
    let computer = Computer::new();
    let other = computer.open("other", false).await;
    other.write_file("theirs.txt", "their words").await.unwrap();
    let machine = computer.open("bot", false).await;
    let mut paths = vec![
        computer.path("data/owner.token"),
        computer.path("project/../data/owner.token"),
        "../../../owner.token".to_owned(),
        "../other/theirs.txt".to_owned(),
    ];
    if cfg!(target_os = "macos") {
        // The same files under the volume they are on, and in another case.
        let real = std::fs::canonicalize(computer.path("data/owner.token")).unwrap();
        paths.push(format!("/System/Volumes/Data{}", real.display()));
        paths.push(computer.path("DATA/Owner.Token"));
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(computer.path("data"), computer.path("project/link")).unwrap();
        paths.push(computer.path("project/link/owner.token"));
        let nowhere = computer.path("project/dangling");
        std::os::unix::fs::symlink(computer.path("data/new.key"), &nowhere).unwrap();
        assert!(machine.write_file(&nowhere, "x").await.is_err());
        assert!(!computer.base.path().join("data/new.key").exists());
    }
    for path in &paths {
        assert!(machine.read_file(path).await.is_err(), "{path}");
        assert!(machine.write_file(path, "x").await.is_err(), "{path}");
        for op in [read(path), edit(path), search(path)] {
            let done = files_done(machine.as_ref(), op).await;
            assert!(done.is_err(), "{path}: {done:?}");
        }
    }
    let found = files_done(machine.as_ref(), search(&computer.path(".")));
    let FilesDone::Search { matches, .. } = found.await.unwrap() else {
        panic!("another answer")
    };
    assert!(
        matches.len() == 1 && matches[0].contains("plain"),
        "{matches:?}"
    );
    let kept = std::fs::read_to_string(computer.path("data/owner.token")).unwrap();
    assert_eq!(kept, "hidden words");
}

/// Its own folder is within what the app keeps, and every tool works in it.
#[tokio::test]
async fn an_agents_folder_is_its_own_wherever_the_app_keeps_it() {
    let computer = Computer::new();
    for confined in [false, true] {
        let machine = computer.open("bot", confined).await;
        machine.write_file("a/b.txt", "my words").await.unwrap();
        files_done(machine.as_ref(), read("a/b.txt")).await.unwrap();
        let found = files_done(machine.as_ref(), search(".")).await.unwrap();
        let FilesDone::Search { matches, .. } = found else {
            panic!("another answer")
        };
        assert_eq!(matches.len(), 1, "{matches:?}");
        files_done(machine.as_ref(), edit("a/b.txt")).await.unwrap();
    }
}

/// A run with no shell reaches no more with its file tools than its own folder.
#[tokio::test]
async fn a_confined_run_stays_in_its_folder_on_somebodys_computer_too() {
    let computer = Computer::new();
    let machine = computer.open("bot", true).await;
    for path in [computer.path("project/src/a.txt"), "~".to_owned()] {
        assert!(machine.read_file(&path).await.is_err(), "{path}");
        for op in [read(&path), search(&path)] {
            assert!(files_done(machine.as_ref(), op).await.is_err(), "{path}");
        }
    }
}
