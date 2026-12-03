//! The screen of a connected machine: each action is a computer task sent through the hub to the
//! machine the conversation works on, whose worker has the seat and the helper.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use jian_protocol::machine::{ComputerAction, ComputerSeat, ComputerTask, TaskResult};
use jian_runtime::ToolEnv;
use jian_store::{AgentId, Database, MachineId, Run, TenantCtx, TenantId, ThreadId, ThreadMachine};

use super::{Seats, TIMEOUT, TOOK_BACK, bare};
use crate::MachineHub;
use crate::machines::exec::HubMachine;

/// How long a pointer is given to leave a machine's screen when its run ends.
const LEAVE: Duration = Duration::from_secs(10);

/// The screens of the machines connected to this gateway, and who uses them.
pub(crate) struct Remote {
    hub: MachineHub,
    /// The runs that used a screen and did not end, and those of them the person stopped there.
    seats: Seats,
    /// Where each of those runs has its pointer, to take it away from there when the run ends.
    at: Mutex<HashMap<String, (TenantId, MachineId)>>,
}

impl Remote {
    pub(crate) fn new(hub: MachineHub) -> Arc<Self> {
        Arc::new(Self {
            hub,
            seats: Seats::default(),
            at: Mutex::default(),
        })
    }

    /// Whether the machine the conversation works on is connected with a screen to act on. A
    /// conversation that was not told to work on a connected machine has none here.
    pub(crate) async fn offered(&self, db: &Database, ctx: &TenantCtx, run: &Run) -> bool {
        match machine_of(db, ctx, &run.thread, &run.agent).await {
            Some(id) => self.hub.has_screen(ctx.id(), &id),
            None => false,
        }
    }

    /// Resolves when the person took back the screen `run` was using.
    pub(crate) async fn interrupted(&self, run: &str) {
        self.seats.interrupted(run).await;
    }

    /// `run` ended: its pointer leaves the screen it used.
    pub(crate) async fn leave(&self, run: &str, seat: &str) {
        let at = self
            .at
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(run);
        if !self.seats.end(run) {
            return;
        }
        let Some((tenant, machine)) = at else { return };
        let gone = ComputerTask {
            session: Some(ComputerSeat {
                id: seat.into(),
                name: String::new(),
                color: String::new(),
            }),
            ..bare(ComputerAction::EndSession)
        };
        let machine = HubMachine::new(self.hub.clone(), tenant, machine);
        // The machine may be gone by now, and its worker lets go of an idle pointer by itself.
        let _ = machine.computer(gone, LEAVE).await;
    }

    /// One action of the run, on the machine its conversation works on.
    pub(super) async fn act(&self, env: &ToolEnv<'_>, task: ComputerTask) -> TaskResult {
        if !self.seats.begin(env.run) {
            return TaskResult::failed("computer", TOOK_BACK);
        }
        let Some(id) = machine_of(env.db, env.ctx, env.thread, env.agent).await else {
            let why = "this conversation does not work on a connected machine";
            return TaskResult::failed("computer", why);
        };
        let tenant = env.ctx.id().clone();
        self.at
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(env.run.to_owned(), (tenant.clone(), id.clone()));
        let machine = HubMachine::new(self.hub.clone(), tenant, id);
        let (action, began) = (task.action, Instant::now());
        let answered = machine.computer(task, TIMEOUT).await;
        // The gateway's side of the screenshot measurements, joined by task id with the worker's
        // log: `task_ms` less the worker's `durationMs` is the round trip between the two.
        if let Ok(result) = &answered {
            tracing::debug!(
                run = env.run,
                task = %result.id,
                ?action,
                task_ms = began.elapsed().as_millis(),
                picture_bytes = result.stdout.len(),
                "a computer task answered"
            );
        }
        match answered {
            // The worker ended the action: the person took the computer back there.
            Ok(result) if result.cancelled && !result.timed_out => {
                self.seats.stop(env.run);
                TaskResult::failed("computer", TOOK_BACK)
            }
            Ok(result) => result,
            Err(error) => TaskResult::failed("computer", error.to_string()),
        }
    }
}

/// The connected machine the agent was told to work on in this conversation.
async fn machine_of(
    db: &Database,
    ctx: &TenantCtx,
    thread: &ThreadId,
    agent: &AgentId,
) -> Option<MachineId> {
    match db.thread_machine(ctx, thread, agent).await {
        Ok(Some(ThreadMachine::Machine(id))) => Some(id),
        _ => None,
    }
}
