//! Keeps the computer from sleeping while a task for this machine runs, and only then: an idle app
//! holds nothing. The lock goes [`LINGER`] after the last task, so an agent's next action, a
//! moment later, does not find the computer asleep.

use std::time::Duration;

use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use super::Lock;

/// How long the lock outlives the last task.
pub const LINGER: Duration = Duration::from_secs(30);

/// Follows `busy` until `stop`, on a thread of its own: on Windows the lock belongs to the thread
/// that took it.
pub fn start(busy: watch::Receiver<usize>, stop: CancellationToken, lock: Lock) {
    let spawned = std::thread::Builder::new()
        .name("jian-awake".into())
        .spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_time()
                .build();
            match runtime {
                Ok(runtime) => runtime.block_on(follow(busy, stop, LINGER, || lock())),
                Err(error) => tracing::warn!(%error, "the computer may sleep during a task"),
            }
        });
    if let Err(error) = spawned {
        tracing::warn!(%error, "the computer may sleep during a task");
    }
}

/// Takes the lock with `take` when the count of running tasks goes above 0, drops it `linger`
/// after it is back to 0, and at `stop` or when the worker is gone.
pub async fn follow<L>(
    mut busy: watch::Receiver<usize>,
    stop: CancellationToken,
    linger: Duration,
    take: impl Fn() -> Option<L>,
) {
    let mut held: Option<L> = None;
    loop {
        let running = *busy.borrow_and_update();
        if running > 0 && held.is_none() {
            held = take();
        }
        let lingering = running == 0 && held.is_some();
        tokio::select! {
            changed = busy.changed() => {
                if changed.is_err() {
                    break;
                }
            }
            () = tokio::time::sleep(linger), if lingering => held = None,
            () = stop.cancelled() => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use tokio::sync::watch;
    use tokio_util::sync::CancellationToken;

    use super::{LINGER, follow};

    /// Counts takes and drops of a lock.
    #[derive(Default)]
    struct Counts {
        taken: AtomicUsize,
        dropped: AtomicUsize,
    }

    struct Held(Arc<Counts>);

    impl Drop for Held {
        fn drop(&mut self) {
            self.0.dropped.fetch_add(1, Ordering::SeqCst);
        }
    }

    impl Counts {
        fn now(&self) -> (usize, usize) {
            (
                self.taken.load(Ordering::SeqCst),
                self.dropped.load(Ordering::SeqCst),
            )
        }
    }

    fn following() -> (watch::Sender<usize>, CancellationToken, Arc<Counts>) {
        let (busy, watched) = watch::channel(0);
        let (stop, counts) = (CancellationToken::new(), Arc::new(Counts::default()));
        let take = {
            let counts = counts.clone();
            move || {
                counts.taken.fetch_add(1, Ordering::SeqCst);
                Some(Held(counts.clone()))
            }
        };
        tokio::spawn(follow(watched, stop.clone(), LINGER, take));
        (busy, stop, counts)
    }

    /// Lets the follower see what was sent, on the paused clock.
    async fn settle() {
        tokio::time::sleep(Duration::from_millis(1)).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_running_task_takes_the_wake_lock_once() {
        let (busy, _stop, counts) = following();
        settle().await;
        assert_eq!(counts.now(), (0, 0), "nothing runs");
        busy.send_replace(1);
        settle().await;
        busy.send_replace(2);
        settle().await;
        busy.send_replace(1);
        settle().await;
        assert_eq!(counts.now(), (1, 0), "two overlapping tasks, one lock");
    }

    #[tokio::test(start_paused = true)]
    async fn the_wake_lock_is_dropped_30s_after_the_last_task() {
        let (busy, _stop, counts) = following();
        busy.send_replace(1);
        settle().await;
        busy.send_replace(0);
        tokio::time::sleep(Duration::from_secs(29)).await;
        assert_eq!(counts.now(), (1, 0), "still lingering");
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(counts.now(), (1, 1));
    }

    #[tokio::test(start_paused = true)]
    async fn a_task_inside_the_linger_keeps_the_same_lock() {
        let (busy, _stop, counts) = following();
        busy.send_replace(1);
        settle().await;
        busy.send_replace(0);
        tokio::time::sleep(Duration::from_secs(20)).await;
        busy.send_replace(1);
        settle().await;
        tokio::time::sleep(Duration::from_secs(60)).await;
        assert_eq!(counts.now(), (1, 0), "the same lock, held while it runs");
        busy.send_replace(0);
        tokio::time::sleep(LINGER + Duration::from_secs(1)).await;
        assert_eq!(counts.now(), (1, 1));
    }

    #[tokio::test(start_paused = true)]
    async fn stopping_drops_the_wake_lock_at_once() {
        let (busy, stop, counts) = following();
        busy.send_replace(1);
        settle().await;
        stop.cancel();
        settle().await;
        assert_eq!(counts.now(), (1, 1));
    }
}
