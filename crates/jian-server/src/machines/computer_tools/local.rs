//! The screen of the computer the gateway is on: the helper runs in this process.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use jian_protocol::machine::{ComputerAction, ComputerSeat, ComputerTask, TaskResult};
pub use jian_remote::computer::HelperCommand;
use jian_remote::computer::{ComputerSession, run_computer_task};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use super::{Runs, Seats, TIMEOUT, TOOK_BACK, bare};

/// How often pointers nobody moves are looked at.
const TICK: Duration = Duration::from_secs(5);

/// The screen of this computer, and who uses it. One per process: there is one screen.
pub struct Computer {
    session: Arc<ComputerSession>,
    /// The runs that used it and did not end, and those of them the person stopped.
    seats: Seats,
    /// Ends what is being done. Another takes its place each time.
    doing: Mutex<CancellationToken>,
}

impl std::fmt::Debug for Computer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Computer").finish_non_exhaustive()
    }
}

impl Computer {
    /// The screen, through the helper that `command` starts when it is first needed.
    #[must_use]
    pub fn new(command: HelperCommand) -> Arc<Self> {
        Arc::new(Self {
            session: Arc::new(ComputerSession::new(Some(command))),
            seats: Seats::default(),
            doing: Mutex::default(),
        })
    }

    /// Tells when the screen begins and ceases to be used.
    #[must_use]
    pub fn uses(&self) -> Uses {
        Uses {
            runs: self.seats.runs.subscribe(),
            last: false,
        }
    }

    /// The person takes their computer back: what is being done ends there, and so does each run
    /// that uses the screen.
    pub fn interrupt(&self) {
        let before = {
            let mut doing = self.doing.lock().unwrap_or_else(PoisonError::into_inner);
            std::mem::take(&mut *doing)
        };
        before.cancel();
        self.seats.stop_all();
    }

    /// Resolves when the person stopped `run` by taking their computer back.
    pub(crate) async fn interrupted(&self, run: &str) {
        self.seats.interrupted(run).await;
    }

    /// `run` ended: its pointer leaves the screen.
    pub(crate) async fn leave(&self, run: &str, seat: &str) {
        if self.seats.end(run) {
            let gone = ComputerTask {
                session: Some(ComputerSeat {
                    id: seat.into(),
                    name: String::new(),
                    color: String::new(),
                }),
                ..bare(ComputerAction::EndSession)
            };
            let _ = self.session.act(&gone).await;
        }
    }

    /// Looks after the pointers nobody moves until `until`, and takes all of them away then.
    pub async fn look_after(&self, until: CancellationToken) {
        loop {
            tokio::select! {
                () = until.cancelled() => break,
                () = tokio::time::sleep(TICK) => self.session.tick().await,
            }
        }
        self.session.end().await;
    }

    /// One action of `run`. It goes on by itself, so a run that is dropped half way through one
    /// ends it as it should be ended, and not where it happened to be.
    pub(super) async fn act(&self, run: &str, task: ComputerTask) -> TaskResult {
        let doing = {
            let doing = self.doing.lock().unwrap_or_else(PoisonError::into_inner);
            doing.child_token()
        };
        if !self.seats.begin(run) {
            return TaskResult::failed("computer", TOOK_BACK);
        }
        let _ends = doing.clone().drop_guard();
        let session = Arc::clone(&self.session);
        let done = tokio::spawn(async move {
            run_computer_task("computer", &task, TIMEOUT, &doing, &session).await
        });
        done.await
            .unwrap_or_else(|error| TaskResult::failed("computer", error.to_string()))
    }
}

/// When the screen begins and ceases to be used: see [`Computer::uses`].
pub struct Uses {
    runs: watch::Receiver<Runs>,
    last: bool,
}

impl Uses {
    /// Whether it is used, once that is not what it was. `None` when nobody will use it any more.
    pub async fn next(&mut self) -> Option<bool> {
        let last = self.last;
        let runs = self.runs.wait_for(|runs| runs.using.is_empty() == last);
        self.last = !runs.await.ok()?.using.is_empty();
        Some(self.last)
    }
}
