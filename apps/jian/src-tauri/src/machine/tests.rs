//! The machine against a gateway in this process that knows some tokens, welcomes their worker
//! and hands it tasks, with a wake lock that only counts.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use jian_protocol::machine::{
    GatewayMessage, PROTOCOL_VERSION, ShellTask, Task, TaskSpec, Welcome, WorkerMessage,
};
use jian_remote::transport::{ConnectError, ConnectFuture, Connection, Frame, Transport};
use jian_remote::worker::Timings;
use keyring::Entry;
use tokio::sync::mpsc;

use super::{ENTRY, Machine, MachineToken, Setup, Standing};
use crate::session::{SERVICE, Store};

const GATEWAY: &str = "https://home.example.test";

#[derive(Default)]
struct Gateway {
    known: Mutex<Vec<String>>,
    /// What sends to the worker that connected last.
    worker: Mutex<Option<mpsc::Sender<Frame>>>,
}

impl Gateway {
    fn knows(&self, token: &str) {
        self.known.lock().unwrap().push(token.to_owned());
    }

    async fn send(&self, message: &GatewayMessage) {
        let worker = self
            .worker
            .lock()
            .unwrap()
            .clone()
            .expect("a connected worker");
        let text = serde_json::to_string(message).unwrap();
        worker.send(Frame::Text(text)).await.unwrap();
    }
}

struct Fake {
    gateway: Arc<Gateway>,
    token: String,
}

impl Transport for Fake {
    fn connect(&self) -> ConnectFuture<'_> {
        Box::pin(async move {
            if !self.gateway.known.lock().unwrap().contains(&self.token) {
                return Err(ConnectError::Unauthorized);
            }
            let (outgoing, mut from_worker) = mpsc::channel(64);
            let (to_worker, incoming) = mpsc::channel(64);
            *self.gateway.worker.lock().unwrap() = Some(to_worker.clone());
            tokio::spawn(async move {
                while let Some(frame) = from_worker.recv().await {
                    let Frame::Text(text) = frame else { continue };
                    let reply = match serde_json::from_str(&text) {
                        Ok(WorkerMessage::Hello(_)) => GatewayMessage::Welcome(Welcome {
                            protocol_version: PROTOCOL_VERSION,
                            gateway_version: Some("9.9.9".into()),
                            machine_id: Some("m1".into()),
                        }),
                        Ok(WorkerMessage::Ping { nonce }) => GatewayMessage::Pong { nonce },
                        _ => continue,
                    };
                    let text = serde_json::to_string(&reply).unwrap();
                    let _ = to_worker.send(Frame::Text(text)).await;
                }
            });
            Ok(Connection { outgoing, incoming })
        })
    }
}

#[derive(Default)]
struct Locks {
    taken: AtomicUsize,
    dropped: AtomicUsize,
}

struct Held(Arc<Locks>);

impl Drop for Held {
    fn drop(&mut self) {
        self.0.dropped.fetch_add(1, Ordering::SeqCst);
    }
}

struct Home {
    machine: Machine,
    gateway: Arc<Gateway>,
    locks: Arc<Locks>,
    told: Arc<Mutex<Vec<Standing>>>,
}

fn home(folder: &Path) -> Home {
    let credential = keyring::mock::default_credential_builder()
        .build(None, SERVICE, ENTRY)
        .unwrap();
    let tokens = Store::with(Some(Entry::new_with_credential(credential)));
    let (gateway, locks) = (Arc::new(Gateway::default()), Arc::new(Locks::default()));
    let told = Arc::new(Mutex::new(Vec::new()));
    let setup = Setup {
        folder: folder.to_owned(),
        version: "0.0.0-test".into(),
        helper: None,
        browser: None,
        timings: Timings::default(),
        connect: Box::new({
            let gateway = gateway.clone();
            move |_, token| {
                let fake = Fake {
                    gateway: gateway.clone(),
                    token: token.to_owned(),
                };
                Ok(Box::new(fake) as Box<dyn Transport>)
            }
        }),
        lock: Arc::new({
            let locks = locks.clone();
            move || {
                locks.taken.fetch_add(1, Ordering::SeqCst);
                Some(Box::new(Held(locks.clone())) as Box<dyn std::any::Any>)
            }
        }),
        screen: Box::new(|_, _| {}),
        changed: Box::new({
            let told = told.clone();
            move |standing| told.lock().unwrap().push(standing.clone())
        }),
    };
    Home {
        machine: Machine::new(tokens, setup),
        gateway,
        locks,
        told,
    }
}

fn token(machine_id: &str, token: &str) -> MachineToken {
    MachineToken {
        gateway_url: GATEWAY.into(),
        machine_id: machine_id.into(),
        token: token.into(),
    }
}

async fn until(what: &str, done: impl Fn() -> bool) {
    for _ in 0..200 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("never: {what}");
}

fn connected(folder: &Path) -> bool {
    std::fs::read_to_string(folder.join("machine/state.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .is_some_and(|state| state["connected"] == true)
}

#[tokio::test]
async fn registers_once_and_reuses_the_stored_token() {
    let folder = tempfile::tempdir().unwrap();
    let home = home(folder.path());
    home.gateway.knows("jrm_one");
    let Standing::Register { name } = home.machine.start(GATEWAY) else {
        panic!("no token yet: the panel registers this computer");
    };
    assert!(!name.is_empty());
    let running = Standing::Running {
        machine_id: "m1".into(),
    };
    assert_eq!(home.machine.set(&token("m1", "jrm_one")), running);
    assert_eq!(home.machine.start(GATEWAY), running, "a new panel session");
    home.machine.stop();
    assert_eq!(home.machine.start(GATEWAY), running, "the app opened again");
    assert_eq!(
        home.machine.0.tokens.current(),
        Some(token("m1", "jrm_one"))
    );
    until("connected", || connected(folder.path())).await;
    let Standing::Register { .. } = home.machine.start("https://other.example.test") else {
        panic!("another gateway does not get this one's machine");
    };
    home.machine.stop();
}

#[tokio::test]
async fn a_refused_machine_token_registers_again_once() {
    let folder = tempfile::tempdir().unwrap();
    let home = home(folder.path());
    home.machine.set(&token("m1", "jrm_revoked"));
    until("asked for a new token", || {
        home.told.lock().unwrap().len() == 1
    })
    .await;
    assert!(matches!(
        home.told.lock().unwrap()[0],
        Standing::Register { .. }
    ));
    assert_eq!(home.machine.0.tokens.current(), None);

    home.machine.set(&token("m2", "jrm_refused_too"));
    until("refused again", || home.told.lock().unwrap().len() == 2).await;
    assert_eq!(home.told.lock().unwrap()[1], Standing::Off, "no loop");
    assert_eq!(home.machine.0.tokens.current(), None);
    assert!(home.machine.live().is_none());
}

#[tokio::test]
async fn sign_out_revokes_the_machine_and_clears_its_token() {
    let folder = tempfile::tempdir().unwrap();
    let home = home(folder.path());
    home.gateway.knows("jrm_one");
    home.machine.set(&token("m1", "jrm_one"));
    until("connected", || connected(folder.path())).await;
    assert_eq!(home.machine.sign_out().as_deref(), Some("m1"));
    assert_eq!(home.machine.0.tokens.current(), None);
    assert!(home.machine.live().is_none());
    until("the worker stopped", || !connected(folder.path())).await;
    assert!(matches!(
        home.machine.start(GATEWAY),
        Standing::Register { .. }
    ));
    assert_eq!(home.machine.sign_out(), None, "nothing left to revoke");
}

#[tokio::test]
async fn the_worker_state_lives_in_the_apps_data_folder() {
    let folder = tempfile::tempdir().unwrap();
    let home = home(folder.path());
    home.gateway.knows("jrm_one");
    home.machine.set(&token("m1", "jrm_one"));
    until("connected", || connected(folder.path())).await;
    let state = std::fs::read_to_string(folder.path().join("machine/state.json")).unwrap();
    assert!(state.contains(GATEWAY));
    assert!(
        !state.contains("jrm_one"),
        "the token stays in the keychain"
    );
    home.machine.stop();
}

#[tokio::test]
async fn an_idle_app_holds_no_wake_lock() {
    let folder = tempfile::tempdir().unwrap();
    let home = home(folder.path());
    home.gateway.knows("jrm_one");
    home.machine.set(&token("m1", "jrm_one"));
    until("connected", || connected(folder.path())).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(home.locks.taken.load(Ordering::SeqCst), 0);
    home.machine.stop();
}

#[tokio::test]
async fn sign_out_drops_the_wake_lock() {
    let folder = tempfile::tempdir().unwrap();
    let home = home(folder.path());
    home.gateway.knows("jrm_one");
    home.machine.set(&token("m1", "jrm_one"));
    until("connected", || connected(folder.path())).await;
    let task = GatewayMessage::Task(Task {
        id: "t1".into(),
        timeout_ms: 60_000,
        spec: TaskSpec::Shell(ShellTask {
            command: "sleep 30".into(),
            cwd: None,
            env: BTreeMap::default(),
        }),
    });
    home.gateway.send(&task).await;
    until("the lock is taken", || {
        home.locks.taken.load(Ordering::SeqCst) == 1
    })
    .await;
    assert_eq!(home.locks.dropped.load(Ordering::SeqCst), 0);
    home.machine.sign_out();
    until("the lock is dropped", || {
        home.locks.dropped.load(Ordering::SeqCst) == 1
    })
    .await;
}
