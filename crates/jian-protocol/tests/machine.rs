//! The messages as the gateway writes and reads them: the JSON a peer of this version must keep
//! accepting and producing.

// clippy.toml excuses `#[test]` bodies, not the helpers they call.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use serde_json::{Value, json};

use jian_protocol::machine::*;
use serde::Serialize;

fn wire<T: Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap()
}

#[test]
fn a_task_reads_as_the_gateway_writes_it() {
    let line = json!({
        "type": "task",
        "id": "t1",
        "timeoutMs": 30000,
        "spec": { "kind": "files", "op": "git-file", "root": "/repo", "path": "src/a.rs",
                  "against": "HEAD", "maxBytes": 1000 }
    });
    let GatewayMessage::Task(task) = serde_json::from_value(line.clone()).unwrap() else {
        panic!("not a task");
    };
    assert!(matches!(
        &task.spec,
        TaskSpec::Files(FilesOp::GitFile { root, against, max_bytes: 1000, .. })
            if root == "/repo" && against == "HEAD"
    ));
    // The same bytes back: the TypeScript client is generated from these shapes.
    assert_eq!(wire(&GatewayMessage::Task(task)), line);

    let shell = json!({ "type": "task", "id": "t2", "timeoutMs": 1000,
                        "spec": { "kind": "shell", "command": "ls" } });
    let GatewayMessage::Task(task) = serde_json::from_value(shell).unwrap() else {
        panic!("not a task");
    };
    assert!(
        matches!(task.spec, TaskSpec::Shell(ShellTask { ref env, cwd: None, .. }) if env.is_empty())
    );
}

#[test]
fn the_worker_never_names_a_tenant_or_machine() {
    let hello = WorkerMessage::Hello(Hello {
        protocol_version: PROTOCOL_VERSION,
        worker_version: "1.0.0".into(),
        os: "linux".into(),
        arch: "x86_64".into(),
        hostname: "box".into(),
        system: "Ubuntu 24.04".into(),
        capabilities: vec![CAP_SHELL.into()],
        ui_state: UiState::Unknown,
    });
    let text = serde_json::to_string(&hello).unwrap();
    assert!(!text.to_lowercase().contains("tenant"));
    assert!(!text.contains("machineId"));
    assert_eq!(wire(&hello)["type"], "hello");
    assert_eq!(wire(&hello)["protocolVersion"], PROTOCOL_VERSION);
}

#[test]
fn results_and_answers_are_tagged_for_the_gateway() {
    let result = WorkerMessage::Result(TaskResult {
        id: "t1".into(),
        exit_code: Some(1),
        files: Some(FilesAnswer::Failed(FilesFailure {
            op: FilesOpName::ReadBytes,
            problem: FilesProblem::NotRepository,
            message: "no".into(),
        })),
        ..TaskResult::default()
    });
    let value = wire(&result);
    assert_eq!(value["type"], "result");
    assert_eq!(value["files"]["status"], "failed");
    assert_eq!(value["files"]["op"], "read-bytes");
    assert_eq!(value["files"]["problem"], "not-repository");
    assert_eq!(
        serde_json::from_value::<WorkerMessage>(value).unwrap(),
        result
    );

    let state = WorkerMessage::ForwardState(ForwardState {
        id: "f".into(),
        status: ForwardStatus::Open { local_port: 41_001 },
    });
    assert_eq!(
        wire(&state),
        json!({ "type": "forwardState", "id": "f", "status": "open", "localPort": 41001 })
    );
}

#[test]
fn a_forward_listens_on_loopback_unless_told_otherwise() {
    let forward: ForwardAssignment =
        serde_json::from_value(json!({ "id": "f", "port": 3000 })).unwrap();
    assert_eq!(forward.bind, "127.0.0.1");
}

#[test]
fn refuses_what_it_does_not_know() {
    assert!(serde_json::from_value::<GatewayMessage>(json!({ "type": "format" })).is_err());
    let unknown_kind =
        json!({ "type": "task", "id": "t", "timeoutMs": 1, "spec": { "kind": "teleport" } });
    assert!(serde_json::from_value::<GatewayMessage>(unknown_kind).is_err());
    let no_op = json!({ "type": "task", "id": "t", "timeoutMs": 1, "spec": { "kind": "browser" } });
    assert!(serde_json::from_value::<GatewayMessage>(no_op).is_err());
}

#[test]
fn a_browser_task_round_trips_every_operation() {
    let page = || "p1".to_string();
    let tasks = [
        (BrowserTask::Open { name: None }, json!({ "op": "open" })),
        (
            BrowserTask::Open {
                name: Some("a/t".into()),
            },
            json!({ "op": "open", "name": "a/t" }),
        ),
        (
            BrowserTask::Front { name: "a/t".into() },
            json!({ "op": "front", "name": "a/t" }),
        ),
        (
            BrowserTask::Navigate {
                page: page(),
                url: "https://example.test/".into(),
            },
            json!({ "op": "navigate", "page": "p1", "url": "https://example.test/" }),
        ),
        (
            BrowserTask::Page { page: page() },
            json!({ "op": "page", "page": "p1" }),
        ),
        (
            BrowserTask::Evaluate {
                page: page(),
                expression: "1+1".into(),
            },
            json!({ "op": "evaluate", "page": "p1", "expression": "1+1" }),
        ),
        (
            BrowserTask::Input {
                page: page(),
                input: BrowserInput::Click { x: 1.5, y: 2.0 },
            },
            json!({ "op": "input", "page": "p1", "input": { "kind": "click", "x": 1.5, "y": 2.0 } }),
        ),
        (
            BrowserTask::Input {
                page: page(),
                input: BrowserInput::Point {
                    x: 1.0,
                    y: 2.0,
                    press: true,
                },
            },
            json!({ "op": "input", "page": "p1",
                    "input": { "kind": "point", "x": 1.0, "y": 2.0, "press": true } }),
        ),
        (
            BrowserTask::Input {
                page: page(),
                input: BrowserInput::Text { text: "hi".into() },
            },
            json!({ "op": "input", "page": "p1", "input": { "kind": "text", "text": "hi" } }),
        ),
        (
            BrowserTask::Input {
                page: page(),
                input: BrowserInput::Key {
                    key: BrowserKey::Enter,
                },
            },
            json!({ "op": "input", "page": "p1", "input": { "kind": "key", "key": "enter" } }),
        ),
        (
            BrowserTask::Text { page: page() },
            json!({ "op": "text", "page": "p1" }),
        ),
        (
            BrowserTask::Screenshot { page: page() },
            json!({ "op": "screenshot", "page": "p1" }),
        ),
        (
            BrowserTask::Pdf { page: page() },
            json!({ "op": "pdf", "page": "p1" }),
        ),
        (
            BrowserTask::Dress {
                page: page(),
                name: "Mia".into(),
                color: "#112233".into(),
            },
            json!({ "op": "dress", "page": "p1", "name": "Mia", "color": "#112233" }),
        ),
        (
            BrowserTask::Leave { page: page() },
            json!({ "op": "leave", "page": "p1" }),
        ),
        (
            BrowserTask::Rest { page: page() },
            json!({ "op": "rest", "page": "p1" }),
        ),
        (
            BrowserTask::Follow { page: page() },
            json!({ "op": "follow", "page": "p1" }),
        ),
        (
            BrowserTask::Close { page: page() },
            json!({ "op": "close", "page": "p1" }),
        ),
    ];
    for (task, mut spec) in tasks {
        spec["kind"] = json!("browser");
        let message = GatewayMessage::Task(Task {
            id: "t".into(),
            timeout_ms: 1000,
            spec: TaskSpec::Browser(task),
        });
        let line = json!({ "type": "task", "id": "t", "timeoutMs": 1000, "spec": spec });
        assert_eq!(wire(&message), line);
        assert_eq!(
            serde_json::from_value::<GatewayMessage>(line).unwrap(),
            message
        );
    }

    let answers = [
        (
            BrowserAnswer::Opened { page: page() },
            json!({ "answer": "opened", "page": "p1" }),
        ),
        (BrowserAnswer::Done, json!({ "answer": "done" })),
        (
            BrowserAnswer::Page {
                url: "https://example.test/".into(),
                title: "T".into(),
            },
            json!({ "answer": "page", "url": "https://example.test/", "title": "T" }),
        ),
        (
            BrowserAnswer::Value {
                value: json!({ "n": [1, null] }),
            },
            json!({ "answer": "value", "value": { "n": [1, null] } }),
        ),
        (
            BrowserAnswer::Input { done: true },
            json!({ "answer": "input", "done": true }),
        ),
        (
            BrowserAnswer::Rest { told: None },
            json!({ "answer": "rest" }),
        ),
        (
            BrowserAnswer::Rest {
                told: Some("asked".into()),
            },
            json!({ "answer": "rest", "told": "asked" }),
        ),
        (
            BrowserAnswer::Text { text: "x".into() },
            json!({ "answer": "text", "text": "x" }),
        ),
        (
            BrowserAnswer::Bytes {
                base64: "AAE=".into(),
            },
            json!({ "answer": "bytes", "base64": "AAE=" }),
        ),
        (
            BrowserAnswer::Failed {
                problem: BrowserProblem::Closed,
                message: "gone".into(),
            },
            json!({ "answer": "failed", "problem": "closed", "message": "gone" }),
        ),
    ];
    for (answer, value) in answers {
        let result = WorkerMessage::Result(TaskResult {
            id: "t".into(),
            browser: Some(answer),
            ..TaskResult::default()
        });
        assert_eq!(wire(&result)["browser"], value);
        assert_eq!(
            serde_json::from_value::<WorkerMessage>(wire(&result)).unwrap(),
            result
        );
    }
}

#[test]
fn channel_frames_carry_their_channel() {
    let frame = encode_channel_frame(0x0102_0304, b"abc");
    assert_eq!(&frame[..4], &[1, 2, 3, 4]);
    assert_eq!(
        decode_channel_frame(&frame),
        Some((0x0102_0304, &b"abc"[..]))
    );
    assert_eq!(decode_channel_frame(&[1, 2, 3]), None);
    assert_eq!(decode_channel_frame(&[0, 0, 0, 7]), Some((7, &[][..])));
}
