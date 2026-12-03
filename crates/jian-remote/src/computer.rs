//! Computer Use tasks: one action on the primary display, through a helper process that is this
//! binary run as `computer-helper` (the `jian-computer-use` crate does the platform work).

mod helper;
pub mod macos;
mod outcome;
mod session;

use std::time::Duration;

use jian_protocol::machine::{ComputerErrorCode, ComputerTask, TaskResult};
use tokio_util::sync::CancellationToken;

use crate::log::Logger;

pub use helper::HelperCommand;
pub use outcome::{ActionError, Done};
pub use session::{ComputerSession, SEAT_IDLE};

const TIMED_OUT: &str = "Computer action timed out. It was stopped, and part of it may have reached the screen: take a screenshot before going on.";
const CANCELLED: &str = "Computer action was cancelled. It was stopped, and part of it may have reached the screen: take a screenshot before going on.";
const TOOK_BACK: &str = "The person took their computer back.";

/// Runs one action within its time limit. Always answers, so the gateway's task never waits on
/// its own timeout instead.
pub async fn run_computer_task(
    id: &str,
    task: &ComputerTask,
    timeout: Duration,
    cancel: &CancellationToken,
    session: &ComputerSession,
    log: &Logger,
) -> TaskResult {
    // Cancelled, so the gateway stops the run as it does when the person takes the computer back
    // during an action.
    if session.taken_back(task) {
        return TaskResult {
            exit_code: None,
            cancelled: true,
            ..failure(
                id,
                &ActionError::refused(TOOK_BACK, ComputerErrorCode::Failed),
            )
        };
    }
    let taking_back = session.taking_back();
    let outcome = tokio::select! {
        outcome = session.act(task) => Ok(outcome),
        () = tokio::time::sleep(timeout) => Err((TIMED_OUT, true)),
        () = cancel.cancelled() => Err((CANCELLED, false)),
        () = taking_back.cancelled() => Err((TOOK_BACK, false)),
    };
    match outcome {
        Ok(Ok(done)) => {
            let action = format!("{:?}", task.action);
            let figures = done.timings.fields();
            let mut fields = vec![("taskId", id), ("action", action.as_str())];
            fields.extend(figures.iter().map(|(name, value)| (*name, value.as_str())));
            log.debug("Computer action timed", &fields);
            TaskResult {
                id: id.into(),
                exit_code: Some(0),
                computer: Some(outcome::done_outcome(&done)),
                stdout: done.stdout,
                stderr: done.stderr,
                ..TaskResult::default()
            }
        }
        Ok(Err(error)) => failure(id, &error),
        Err((message, timed_out)) => {
            // Answering alone would leave the helper at it: a stuck action could still press
            // something after the agent was told it had failed, under whatever came next.
            session.abort().await;
            let error = if timed_out {
                ActionError::timeout(message)
            } else {
                ActionError::unclassified(message)
            };
            TaskResult {
                exit_code: None,
                timed_out,
                cancelled: !timed_out,
                ..failure(id, &error)
            }
        }
    }
}

fn failure(id: &str, error: &ActionError) -> TaskResult {
    TaskResult {
        id: id.into(),
        exit_code: Some(1),
        stderr: error.message.clone(),
        computer: Some(outcome::failed_outcome(error)),
        ..TaskResult::default()
    }
}

#[cfg(all(test, unix))]
mod tests;
