//! The `LISTEN` side of the queue: a nudge when a job is enqueued, so that it does not wait for
//! the next poll. The same connection hears that a run is to stop, wherever that was asked.

use sqlx::postgres::PgListener;
use tokio::sync::broadcast;

use super::CHANNEL;
use crate::runs::STOP_CHANNEL;
use crate::{Database, SlotId, StoreError};

/// A connection that hears every job enqueued, from any instance.
///
/// A nudge is only a hint: it can be lost (the connection dropped and came back, the instance was
/// busy) and a job is never *only* announced, it is a row. The poll is what guarantees a job runs;
/// this makes it run sooner.
pub struct JobWakeups {
    listener: PgListener,
    stops: broadcast::Sender<String>,
}

impl Database {
    /// Starts listening for enqueued jobs. It keeps one connection of the pool for as long as it
    /// lives.
    pub async fn job_wakeups(&self) -> Result<JobWakeups, StoreError> {
        const ACTION: &str = "listen for jobs";
        let mut listener = PgListener::connect_with(&self.pool)
            .await
            .map_err(StoreError::query(ACTION))?;
        listener
            .listen_all([CHANNEL, STOP_CHANNEL])
            .await
            .map_err(StoreError::query(ACTION))?;
        Ok(JobWakeups {
            listener,
            stops: self.stops.clone(),
        })
    }
}

impl JobWakeups {
    /// Waits for the next job and returns its slot, so a caller that does not own the slot can
    /// ignore it. `None` for a nudge whose text is not a slot. The connection is re-made by
    /// itself when it drops; nudges sent meanwhile are lost, and the poll covers them. While it
    /// waits, the runs of this process hear the stops asked of other instances
    /// ([`Database::run_stop_notices`]).
    pub async fn next(&mut self) -> Result<Option<SlotId>, StoreError> {
        loop {
            let notification = self
                .listener
                .recv()
                .await
                .map_err(StoreError::query("wait for a job"))?;
            if notification.channel() == STOP_CHANNEL {
                // Nobody listening means no run is in hand here.
                let _ = self.stops.send(notification.payload().to_owned());
                continue;
            }
            return Ok(notification
                .payload()
                .parse::<u16>()
                .ok()
                .and_then(SlotId::new));
        }
    }
}
