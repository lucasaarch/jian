//! Running tasks side by side, and the outbox: every result stays here until the gateway
//! acknowledges it, so one finished while the connection was down is not lost.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use jian_protocol::machine::{
    TASK_TIMEOUT_MAX_MS, Task, TaskId, TaskOutput, TaskResult, TaskSpec, WorkerMessage,
};
use tokio::sync::{Notify, watch};
use tokio_util::sync::CancellationToken;

use crate::browser::Pages;
use crate::computer::{ComputerSession, run_computer_task};
use crate::files::{FilesConfig, run_files_task};
use crate::log::Logger;
use crate::outgoing::{Outgoing, Sender};
use crate::result::fit;
use crate::shell::{env_names, run_process, run_shell};
use crate::state::StateFile;
use crate::update::{UpdateConfig, run_update_task};

/// Past a task's own limit, the worker gives up on one that did not stop itself.
const GRACE: Duration = Duration::from_secs(15);
/// Results kept for a gateway that is away. Past this the oldest go: the gateway has given up on
/// those tasks long before.
const OUTBOX_MAX: usize = 100;

/// What tasks need from the worker.
pub struct Context {
    /// The limits and refusals for file tasks.
    pub files: FilesConfig,
    /// The Computer Use session.
    pub computer: Arc<ComputerSession>,
    /// The pages of the browser the person sees.
    pub pages: Arc<Pages>,
    /// Where the worker records its state.
    pub state: StateFile,
    /// Where the worker logs.
    pub log: Arc<Logger>,
    /// How to update, or nothing when this build cannot.
    pub update: Option<UpdateConfig>,
    /// How long after an update's result the worker exits even if it was never acknowledged.
    pub update_grace: Duration,
    /// The authenticated gateway transport, used for package downloads.
    pub transport: Arc<dyn crate::transport::Transport>,
}

pub struct Tasks {
    running: Mutex<HashMap<TaskId, CancellationToken>>,
    /// How many are in `running`, told each time it changes.
    busy: watch::Sender<usize>,
    /// Results in the order they finished, as the frames that carry them.
    outbox: Mutex<Vec<(TaskId, String)>>,
    /// The update whose acknowledgement lets the worker restart.
    update: Mutex<Option<String>>,
    /// Signalled once the worker should exit for its new binary.
    pub restart: Notify,
    context: Context,
    events: Sender,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Tasks {
    pub fn new(context: Context, events: Sender) -> Arc<Self> {
        Arc::new(Self {
            running: Mutex::default(),
            busy: watch::Sender::new(0),
            outbox: Mutex::default(),
            update: Mutex::default(),
            restart: Notify::new(),
            context,
            events,
        })
    }

    pub fn busy(&self) -> watch::Receiver<usize> {
        self.busy.subscribe()
    }

    /// Every unacknowledged result, oldest first, to send after a reconnect.
    pub fn unacknowledged(&self) -> Vec<String> {
        lock(&self.outbox)
            .iter()
            .map(|(_, frame)| frame.clone())
            .collect()
    }

    pub fn result_frame(&self, id: &str) -> Option<String> {
        lock(&self.outbox)
            .iter()
            .find(|(held, _)| held == id)
            .map(|(_, frame)| frame.clone())
    }

    pub fn ack(&self, id: &str) {
        lock(&self.outbox).retain(|(held, _)| held != id);
        if lock(&self.update).as_deref() == Some(id) {
            self.restart.notify_one();
        }
    }

    pub fn cancel(&self, id: &str) {
        if let Some(token) = lock(&self.running).get(id) {
            token.cancel();
        }
    }

    pub fn cancel_all(&self) {
        for token in lock(&self.running).values() {
            token.cancel();
        }
    }

    /// A task the worker could not read: answered at once so the gateway does not wait on it.
    /// Queued from a task of its own, since the caller is the loop that drains the queue.
    pub fn reject(self: &Arc<Self>, id: &str, message: &str) {
        self.context
            .log
            .warn("Task refused", &[("taskId", id), ("error", message)]);
        let (tasks, result) = (self.clone(), TaskResult::failed(id, message));
        tokio::spawn(async move { tasks.finish(result).await });
    }

    /// Starts `task` unless it is running already. One that finished already is not run again:
    /// its result frame is answered, for the caller to send again.
    pub fn start(self: &Arc<Self>, task: Task) -> Option<String> {
        if lock(&self.running).contains_key(&task.id) {
            return None;
        }
        if let Some(frame) = self.result_frame(&task.id) {
            return Some(frame);
        }
        let cancel = CancellationToken::new();
        {
            let mut running = lock(&self.running);
            running.insert(task.id.clone(), cancel.clone());
            self.busy.send_replace(running.len());
        }
        let tasks = self.clone();
        tokio::spawn(async move {
            let started = Instant::now();
            let kind = task.spec.kind();
            let result = tasks.run(&task, &cancel).await;
            let ok = result.exit_code == Some(0);
            let duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            let (code, took) = (format!("{:?}", result.exit_code), duration_ms.to_string());
            let fields = [
                ("taskId", task.id.as_str()),
                ("kind", kind),
                ("exitCode", &code),
                ("durationMs", &took),
            ];
            tasks.context.log.info("Task finished", &fields);
            tasks.context.state.ran(kind, ok, duration_ms);
            {
                let mut running = lock(&tasks.running);
                running.remove(&task.id);
                tasks.busy.send_replace(running.len());
            }
            tasks.finish(result).await;
        });
        None
    }

    async fn finish(self: &Arc<Self>, result: TaskResult) {
        let id = result.id.clone();
        let (_, frame) = fit(result);
        // What the result costs on the wire, for the screenshot measurements.
        let bytes = frame.len().to_string();
        self.context
            .log
            .debug("Result ready", &[("taskId", &id), ("frameBytes", &bytes)]);
        {
            let mut outbox = lock(&self.outbox);
            if !outbox.iter().any(|(held, _)| *held == id) {
                outbox.push((id.clone(), frame));
            }
            if outbox.len() > OUTBOX_MAX {
                let dropped = outbox.remove(0).0;
                self.context.log.warn(
                    "Result dropped, never acknowledged",
                    &[("taskId", &dropped)],
                );
            }
        }
        let _ = self.events.send(Outgoing::ResultReady(id)).await;
    }

    async fn run(self: &Arc<Self>, task: &Task, cancel: &CancellationToken) -> TaskResult {
        let id = task.id.as_str();
        let timeout = Duration::from_millis(task.timeout_ms.clamp(1, TASK_TIMEOUT_MAX_MS));
        let context = &self.context;
        let work = async {
            match &task.spec {
                TaskSpec::Shell(shell) => {
                    let names = env_names(&shell.env);
                    context.log.info(
                        "Task started",
                        &[("taskId", id), ("kind", "shell"), ("env", &names)],
                    );
                    let events = self.events.clone();
                    run_shell(id, shell, timeout, cancel, |stream, data| {
                        // Output is best effort: a full queue drops a chunk, the result keeps it.
                        let output = TaskOutput {
                            id: id.into(),
                            stream,
                            data,
                        };
                        let _ = events
                            .try_send(Outgoing::Message(Box::new(WorkerMessage::Output(output))));
                    })
                    .await
                }
                TaskSpec::Process(process) => {
                    let names = env_names(&process.env);
                    context.log.info(
                        "Task started",
                        &[("taskId", id), ("kind", "process"), ("env", &names)],
                    );
                    let events = self.events.clone();
                    run_process(id, process, timeout, cancel, |stream, data| {
                        let output = TaskOutput {
                            id: id.into(),
                            stream,
                            data,
                        };
                        let _ = events
                            .try_send(Outgoing::Message(Box::new(WorkerMessage::Output(output))));
                    })
                    .await
                }
                TaskSpec::Files(op) => {
                    context
                        .log
                        .debug("Task started", &[("taskId", id), ("kind", "files")]);
                    tokio::select! {
                        result = run_files_task(id, op, timeout, &context.files) => result,
                        () = cancel.cancelled() => TaskResult {
                            cancelled: true,
                            exit_code: None,
                            ..TaskResult::failed(id, "Cancelled.")
                        },
                    }
                }
                TaskSpec::Computer(action) => {
                    context
                        .log
                        .debug("Task started", &[("taskId", id), ("kind", "computer")]);
                    let session = &context.computer;
                    run_computer_task(id, action, timeout, cancel, session, &context.log).await
                }
                TaskSpec::Update(update) => {
                    context.log.info(
                        "Task started",
                        &[
                            ("taskId", id),
                            ("kind", "update"),
                            ("version", &update.version),
                        ],
                    );
                    let (result, restart) =
                        run_update_task(id, &update.version, context.update.as_ref()).await;
                    if restart {
                        self.restart_after(id);
                    }
                    result
                }
                TaskSpec::Browser(operation) => {
                    context
                        .log
                        .debug("Task started", &[("taskId", id), ("kind", "browser")]);
                    tokio::select! {
                        answer = context.pages.run(operation) => TaskResult {
                            id: id.into(),
                            exit_code: Some(0),
                            browser: Some(answer),
                            ..TaskResult::default()
                        },
                        () = cancel.cancelled() => TaskResult {
                            cancelled: true,
                            exit_code: None,
                            ..TaskResult::failed(id, "Cancelled.")
                        },
                        () = tokio::time::sleep(timeout) => TaskResult {
                            timed_out: true,
                            exit_code: None,
                            ..TaskResult::failed(id, "The page did not answer in time.")
                        },
                    }
                }
                TaskSpec::PluginPackage(package) => {
                    let prepare = async {
                        let root = context.state.plugin_cache().ok_or_else(|| {
                            "This worker has no persistent package directory.".to_owned()
                        })?;
                        let hash = package.hash.clone();
                        if crate::plugin_package::cached(&root, &hash)
                            .map_err(|why| why.to_string())?
                        {
                            return Ok(());
                        }
                        let files = context
                            .transport
                            .plugin_package(package)
                            .await
                            .map_err(|why| why.to_string())?;
                        tokio::task::spawn_blocking(move || {
                            crate::plugin_package::materialize(&root, &hash, &files)
                        })
                        .await
                        .map_err(|why| why.to_string())?
                        .map(|_| ())
                        .map_err(|why| why.to_string())
                    };
                    tokio::select! {
                        result = prepare => match result {
                            Ok(()) => TaskResult { id: id.into(), exit_code: Some(0), ..TaskResult::default() },
                            Err(why) => TaskResult::failed(id, why),
                        },
                        () = cancel.cancelled() => TaskResult {
                            cancelled: true, exit_code: None, ..TaskResult::failed(id, "Cancelled.")
                        },
                    }
                }
            }
        };
        match tokio::time::timeout(timeout + GRACE, work).await {
            Ok(result) => result,
            Err(_) => TaskResult {
                timed_out: true,
                exit_code: None,
                ..TaskResult::failed(
                    id,
                    "The task did not stop at its time limit and was abandoned.",
                )
            },
        }
    }

    /// The new binary is in place: exit once the gateway has the result, or after a grace
    /// period if it never says so, for the service manager to start the new one.
    fn restart_after(self: &Arc<Self>, id: &str) {
        *lock(&self.update) = Some(id.to_owned());
        let tasks = self.clone();
        let grace = self.context.update_grace;
        tokio::spawn(async move {
            tokio::time::sleep(grace).await;
            tasks.restart.notify_one();
        });
    }
}
