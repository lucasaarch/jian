//! `GET /v1/link`: the one outbound WebSocket each gateway instance keeps with the relay, and
//! the delivery of the outbox over it.
//!
//! The key is checked before the upgrade, so a bad one is a plain 401 and never a socket. Then
//! every socket of a key takes that key's rows itself, one at a time (see `claim`), which gives
//! the guarantees: a row goes to one socket of its key, spread over the key's sockets, never to
//! two at once even across relay instances on one database, and never to another key's socket.
//! Delivery is at least once: an event not acked within 60 seconds goes back to the queue, and a
//! row older than 24 hours is dropped (`claim::ACK_WAIT_SECONDS`, `claim::KEEP_SECONDS`).
//!
//! Sockets wake on the outbox's `NOTIFY` and on [`RelayState::sweep`], which the relay also runs
//! every [`SWEEP_EVERY`] as a safety net for a lost notification and to see expired claims.
//!
//! A key revoked while its sockets are open ends them with `CLOSE_KEY_REVOKED` (4003): a trigger
//! notifies `relay_key_revoked`, and on that, on every sweep and when the listener reconnects,
//! each socket asks whether its own key is revoked. Only those moments ask, never an outbox
//! event. A revoked key's rows are never claimed, so nothing is sent in the window before the
//! close, and the sweep deletes them. All
//! of it lives in the [`RelayState`], none in a global, so two relays in one process (two tests,
//! or a test and the gateway it drives) never share it.

mod claim;
mod socket;

use std::sync::Weak;
use std::time::Duration;

use axum::extract::State;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use jian_protocol::relay::link::MAX_LINK_FRAME_BYTES;
use sqlx::postgres::PgListener;
use tokio::sync::{OnceCell, watch};
use tokio::time::MissedTickBehavior;

use crate::http::Inner;
use crate::store::{KEY_REVOKED_CHANNEL, OUTBOX_CHANNEL};
use crate::{RelayError, RelayState};

/// How often the relay sweeps the outbox and wakes its sockets without a notification.
const SWEEP_EVERY: Duration = Duration::from_secs(15);

/// What a relay's link sockets share: the signal that wakes them, and the one listener that
/// raises it.
pub(crate) struct LinkHub {
    /// A counter bumped on every wake: a socket busy sending when it moves still sees the change.
    wake: watch::Sender<u64>,
    /// A counter bumped when sockets must check whether their key is revoked: a revocation, a
    /// sweep, a listener that reconnected.
    recheck: watch::Sender<u64>,
    /// Set once the relay listens for the outbox's notifications.
    listening: OnceCell<()>,
}

impl LinkHub {
    pub(crate) fn new() -> Self {
        Self {
            wake: watch::Sender::new(0),
            recheck: watch::Sender::new(0),
            listening: OnceCell::new(),
        }
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<u64> {
        self.wake.subscribe()
    }

    pub(crate) fn subscribe_recheck(&self) -> watch::Receiver<u64> {
        self.recheck.subscribe()
    }

    fn recheck(&self) {
        self.recheck.send_modify(|n| *n = n.wrapping_add(1));
    }

    fn wake(&self) {
        self.wake.send_modify(|n| *n = n.wrapping_add(1));
    }
}

/// Upgrades a request with a valid relay key to a link socket; any other is refused before the
/// upgrade.
pub(crate) async fn connect(
    State(relay): State<RelayState>,
    headers: HeaderMap,
    upgrade: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    // The key first: a request without one learns nothing, not even whether it was an upgrade.
    let key = match relay.inner().caller(&headers).await {
        Ok(key) => key,
        Err(refusal) => return refusal.into_response(),
    };
    let upgrade = match upgrade {
        Ok(upgrade) => upgrade,
        Err(rejection) => return rejection.into_response(),
    };
    upgrade
        .max_message_size(MAX_LINK_FRAME_BYTES)
        .max_frame_size(MAX_LINK_FRAME_BYTES)
        .on_upgrade(move |ws| socket::serve(relay, key, ws))
}

impl RelayState {
    /// Deletes the outbox rows that are acked or older than 24 hours, by the relay's clock, and
    /// wakes this relay's link sockets so they take the events whose ack wait ran out. Answers
    /// how many rows were deleted.
    ///
    /// The relay runs it every few seconds once a gateway has connected; a test calls it after
    /// moving a manual clock. Running it on several relays at once is harmless.
    pub async fn sweep(&self) -> Result<u64, RelayError> {
        sweep(self.inner()).await
    }

    /// Starts listening for the outbox's notifications, once per relay. Answers when the relay
    /// listens, so a row written after it wakes the sockets.
    async fn listen(&self) -> Result<(), RelayError> {
        const ACTION: &str = "listen for the outbox";
        self.inner()
            .link
            .listening
            .get_or_try_init(|| async {
                let mut listener = PgListener::connect_with(self.inner().store.pool())
                    .await
                    .map_err(RelayError::query(ACTION))?;
                listener
                    .listen_all([OUTBOX_CHANNEL, KEY_REVOKED_CHANNEL])
                    .await
                    .map_err(RelayError::query(ACTION))?;
                tokio::spawn(watch_outbox(self.downgrade(), listener));
                Ok::<_, RelayError>(())
            })
            .await?;
        Ok(())
    }
}

async fn sweep(relay: &Inner) -> Result<u64, RelayError> {
    let removed = relay.store.sweep_outbox(relay.clock.now()).await?;
    relay.link.wake();
    relay.link.recheck();
    Ok(removed)
}

/// Wakes the sockets on every notification and sweeps on a timer. It holds the relay weakly and
/// ends with it, or when its pool is closed.
async fn watch_outbox(relay: Weak<Inner>, mut listener: PgListener) {
    let mut tick = tokio::time::interval(SWEEP_EVERY);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            note = listener.recv() => {
                let Some(relay) = relay.upgrade() else { return };
                match note {
                    Ok(note) if note.channel() == KEY_REVOKED_CHANNEL => {
                        relay.link.recheck();
                        continue;
                    }
                    Ok(_) => {}
                    Err(sqlx::Error::PoolClosed) => return,
                    // The listener reconnects on the next `recv`; what was notified meanwhile is
                    // lost, so the sockets look anyway.
                    Err(error) => {
                        tracing::warn!(%error, "lost the outbox listener");
                        tokio::time::sleep(Duration::from_secs(1)).await;
                        // A revocation notified meanwhile is lost too.
                        relay.link.recheck();
                    }
                }
                relay.link.wake();
            }
            _ = tick.tick() => {
                let Some(relay) = relay.upgrade() else { return };
                if let Err(error) = sweep(&relay).await {
                    tracing::warn!(%error, "cannot sweep the outbox");
                }
            }
        }
    }
}
