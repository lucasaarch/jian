//! One gateway socket on `/v1/link`, from its hello to its close.
//!
//! The gateway speaks first with a hello; the relay answers with its own and from then on sends
//! every row of the key it can take, one at a time, each time the outbox is written or swept.
//! The other sockets of the key take rows the same way, so the rows spread over them and none is
//! taken by two. What the gateway may send is a ping, a pong or an ack. Anything else ends the
//! socket with a close frame that says why: the relay opens no tunnelled stream yet, so a
//! gateway's open, data or close has no stream to belong to. A socket whose key is revoked ends
//! with 4003 and a reason (see `link`).

use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, WebSocket};
use jian_protocol::relay::link::{
    CLOSE_KEY_REVOKED, CLOSE_UNSUPPORTED_VERSION, CONTROL_STREAM, FrameError,
    LINK_PROTOCOL_VERSION, LinkFrame, LinkKind, decode_frame, encode_frame,
};

use crate::{KeyId, RelayState};

/// How long a new socket has to say hello.
const HELLO_TIMEOUT: Duration = Duration::from_secs(10);

/// WebSocket close codes (RFC 6455, section 7.4.1).
const CLOSE_PROTOCOL_ERROR: u16 = 1002;
const CLOSE_UNSUPPORTED_DATA: u16 = 1003;
const CLOSE_INVALID_DATA: u16 = 1007;
const CLOSE_TOO_BIG: u16 = 1009;
const CLOSE_INTERNAL: u16 = 1011;

const TOO_LARGE: &str = "link frame larger than 8 MiB";

/// Why a socket ends.
#[derive(Debug)]
enum End {
    /// The peer closed or the connection broke: nothing is left to tell it.
    Gone,
    /// The relay ends it, with this close code and reason.
    Close(u16, &'static str),
}

/// Serves the socket of `key` until it ends.
pub(crate) async fn serve(relay: RelayState, key: KeyId, mut socket: WebSocket) {
    tracing::debug!(%key, "a link socket connected");
    if let Err(End::Close(code, reason)) = run(&relay, &key, &mut socket).await {
        tracing::debug!(%key, code, reason, "closing a link socket");
        let frame = CloseFrame {
            code,
            reason: reason.into(),
        };
        let _ = socket.send(Message::Close(Some(frame))).await;
    }
    tracing::debug!(%key, "a link socket ended");
}

async fn run(relay: &RelayState, key: &KeyId, socket: &mut WebSocket) -> Result<(), End> {
    match tokio::time::timeout(HELLO_TIMEOUT, next_frame(socket)).await {
        Ok(Ok(LinkFrame {
            stream: CONTROL_STREAM,
            kind: LinkKind::Hello { version },
        })) if version == LINK_PROTOCOL_VERSION => {}
        Ok(Ok(LinkFrame {
            stream: CONTROL_STREAM,
            kind: LinkKind::Hello { .. },
        })) => {
            return Err(End::Close(
                CLOSE_UNSUPPORTED_VERSION,
                "unsupported link version",
            ));
        }
        Ok(Ok(_)) | Err(_) => return Err(End::Close(CLOSE_PROTOCOL_ERROR, "expected hello")),
        Ok(Err(end)) => return Err(end),
    }
    // Listening before the hello answer: a row written once the gateway has its hello wakes it.
    relay.listen().await.map_err(|error| {
        tracing::error!(%error, "cannot listen for the outbox");
        End::Close(CLOSE_INTERNAL, "try again later")
    })?;
    let mut wake = relay.inner().link.subscribe();
    let mut recheck = relay.inner().link.subscribe_recheck();
    // Subscribed first, so a revocation between the key's check and here is not missed.
    ensure_not_revoked(relay, key).await?;
    let claimer =
        crate::ids::random_id("ls_").map_err(|_| End::Close(CLOSE_INTERNAL, "try again later"))?;
    send(
        socket,
        LinkKind::Hello {
            version: LINK_PROTOCOL_VERSION,
        },
    )
    .await?;
    loop {
        deliver(relay, key, &claimer, socket).await?;
        tokio::select! {
            frame = next_frame(socket) => handle(relay, key, socket, frame?).await?,
            // The sender lives in the state this socket holds: it cannot be dropped first.
            _ = wake.changed() => {}
            _ = recheck.changed() => ensure_not_revoked(relay, key).await?,
        }
    }
}

/// Ends the socket when its key was revoked. A failed look-up leaves it open: the next sweep asks
/// again.
async fn ensure_not_revoked(relay: &RelayState, key: &KeyId) -> Result<(), End> {
    match relay.inner().store.key_revoked(key).await {
        Ok(true) => Err(End::Close(CLOSE_KEY_REVOKED, "relay key revoked")),
        Ok(false) => Ok(()),
        Err(error) => {
            tracing::warn!(%error, "cannot check whether a key is revoked");
            Ok(())
        }
    }
}

/// Sends every row the socket can take now.
async fn deliver(
    relay: &RelayState,
    key: &KeyId,
    claimer: &str,
    socket: &mut WebSocket,
) -> Result<(), End> {
    let inner = relay.inner();
    loop {
        let frame = match inner.store.claim(key, claimer, inner.clock.now()).await {
            Ok(Some(frame)) => frame,
            Ok(None) => return Ok(()),
            // The row (if one was taken) goes back to the queue after the ack wait; the next wake
            // tries again.
            Err(error) => {
                tracing::warn!(%error, "cannot take an outbox row");
                return Ok(());
            }
        };
        send(socket, frame.kind).await?;
    }
}

/// Acts on a frame the gateway sent after its hello.
async fn handle(
    relay: &RelayState,
    key: &KeyId,
    socket: &mut WebSocket,
    frame: LinkFrame,
) -> Result<(), End> {
    match (frame.stream, frame.kind) {
        (CONTROL_STREAM, LinkKind::Ping { nonce }) => send(socket, LinkKind::Pong { nonce }).await,
        (CONTROL_STREAM, LinkKind::Pong { .. }) => Ok(()),
        (CONTROL_STREAM, LinkKind::Ack { id }) => {
            let inner = relay.inner();
            // A failed ack is not the gateway's fault: the event comes again after the ack wait,
            // which at-least-once delivery allows.
            if let Err(error) = inner.store.ack(key, &id, inner.clock.now()).await {
                tracing::warn!(%error, "cannot ack an event");
            }
            Ok(())
        }
        (_, LinkKind::Open { .. }) => Err(End::Close(
            CLOSE_PROTOCOL_ERROR,
            "only the relay opens streams",
        )),
        (_, LinkKind::Data { .. } | LinkKind::Close { .. }) => {
            Err(End::Close(CLOSE_PROTOCOL_ERROR, "no such stream"))
        }
        _ => Err(End::Close(CLOSE_PROTOCOL_ERROR, "unexpected link frame")),
    }
}

/// The next frame the gateway sent. Cancel-safe: it only awaits the socket's own `recv`.
async fn next_frame(socket: &mut WebSocket) -> Result<LinkFrame, End> {
    loop {
        let message = match socket.recv().await {
            None => return Err(End::Gone),
            Some(Ok(message)) => message,
            Some(Err(error)) => return Err(read_error(error)),
        };
        match message {
            Message::Text(text) => {
                return decode_frame(text.as_str()).map_err(|error| match error {
                    FrameError::TooLarge(_) => End::Close(CLOSE_TOO_BIG, TOO_LARGE),
                    FrameError::Invalid(_) => {
                        End::Close(CLOSE_INVALID_DATA, "unreadable link frame")
                    }
                });
            }
            Message::Binary(_) => {
                return Err(End::Close(
                    CLOSE_UNSUPPORTED_DATA,
                    "the link carries text frames only",
                ));
            }
            Message::Close(_) => return Err(End::Gone),
            // The socket answers pings by itself.
            Message::Ping(_) | Message::Pong(_) => {}
        }
    }
}

/// A frame over the socket's limit is the protocol's 1009; any other read error is a broken
/// connection, which cannot be told anything.
fn read_error(error: axum::Error) -> End {
    use tokio_tungstenite::tungstenite::Error;

    match error.into_inner().downcast_ref::<Error>() {
        Some(Error::Capacity(_)) => End::Close(CLOSE_TOO_BIG, TOO_LARGE),
        _ => End::Gone,
    }
}

async fn send(socket: &mut WebSocket, kind: LinkKind) -> Result<(), End> {
    let frame = LinkFrame {
        stream: CONTROL_STREAM,
        kind,
    };
    let text = match encode_frame(&frame) {
        Ok(text) => text,
        // Only an event whose row holds more than the webhook route lets in could be too large:
        // it is left for the retention to drop, and the socket goes on.
        Err(error) => {
            tracing::error!(%error, "cannot write a link frame");
            return Ok(());
        }
    };
    socket
        .send(Message::Text(text.into()))
        .await
        .map_err(|_| End::Gone)
}
