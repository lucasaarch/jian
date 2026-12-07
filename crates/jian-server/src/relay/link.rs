//! The gateway's one outbound WebSocket to the relay (`jian_protocol::relay::link`).
//!
//! [`run_link`] dials the relay with the key, says hello, waits for the relay's, and then takes
//! events until the socket ends: each one is queued (`ingress`) and acked only after. A binding
//! change ([`LinkKind::Unbound`]) is applied to the accounts it is about as it comes. It pings
//! every 30 seconds and gives a relay that stays silent for 90 up for dead. Whatever ends a
//! session (the relay closing, a broken connection, a frame it cannot read) is followed by another
//! after the backoff's delay, which starts over once a session got as far as the relay's hello.
//! Two closes end the link for good: 4003, the key was revoked (dialling again would only be
//! refused), and the stop token, which closes the socket with 1001 first.

use std::sync::Arc;
use std::time::Duration;

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt as _, StreamExt as _};
use jian_channel_api::Backoff;
use jian_protocol::relay::link::{
    CLOSE_KEY_REVOKED, CLOSE_UNSUPPORTED_VERSION, CONTROL_STREAM, CloseReason, FrameError,
    LINK_PROTOCOL_VERSION, LinkFrame, LinkKind, MAX_LINK_FRAME_BYTES, decode_frame, encode_frame,
};
use tokio::net::TcpStream;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::http::{HeaderValue, StatusCode, header};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tokio_tungstenite::tungstenite::{self, Message, Utf8Bytes};
use tokio_tungstenite::{
    Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config,
};
use tokio_util::sync::CancellationToken;

use super::RelayConfig;
use super::ingress;
use crate::AppState;
use crate::connectors::bindings::apply_unbound;

/// How long dialling the relay may take, the TLS and the upgrade included.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// How long the relay has to answer the gateway's hello.
const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
/// How often the gateway pings the relay.
const PING_EVERY: Duration = Duration::from_secs(30);
/// How long the relay may say nothing, pongs included, before the link is given up for dead.
const SILENCE: Duration = Duration::from_secs(90);

/// WebSocket close codes (RFC 6455, section 7.4.1).
const CLOSE_GOING_AWAY: u16 = 1001;
const CLOSE_PROTOCOL_ERROR: u16 = 1002;
const CLOSE_UNSUPPORTED_DATA: u16 = 1003;
const CLOSE_INVALID_DATA: u16 = 1007;
const CLOSE_TOO_BIG: u16 = 1009;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
type Sink = SplitSink<Socket, Message>;
type Stream = SplitStream<Socket>;

/// Why [`run_link`] returned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkEnd {
    /// The relay closed with 4003: the key was revoked, and the link stays down until the gateway
    /// is started with another.
    Revoked,
    /// The stop token was cancelled.
    Stopped,
}

/// How one session ended.
#[derive(Clone, Copy)]
enum SessionEnd {
    Revoked,
    Stopped,
    /// Dial again after the backoff; `greeted` says the relay answered the hello this time.
    Retry {
        greeted: bool,
    },
}

/// What the relay sent next.
enum Read {
    Frame(LinkFrame),
    /// A frame the link does not carry: the gateway closes with this code and reason.
    Bad(u16, &'static str),
    /// The socket ended, with the relay's close code when it sent one.
    Closed(Option<u16>),
}

/// Keeps the link to the relay up until the key is revoked or `stop` is cancelled, queueing what
/// the relay delivers into `app`'s database. Sessions that fail are retried after `backoff`.
#[allow(
    clippy::needless_pass_by_value,
    reason = "it is spawned as a task of its own, which must own what it uses"
)]
pub async fn run_link(
    config: Arc<RelayConfig>,
    app: AppState,
    backoff: Backoff,
    stop: CancellationToken,
) -> LinkEnd {
    let tls = match tls_config() {
        Ok(tls) => tls,
        Err(error) => {
            tracing::error!(%error, "the relay link has no TLS setup; it is not opened");
            return LinkEnd::Stopped;
        }
    };
    let mut attempt: u32 = 0;
    loop {
        match session(&config, &app, &tls, &stop).await {
            SessionEnd::Revoked => {
                tracing::error!(
                    "the relay revoked this gateway's key; the link stays down until another JIAN_RELAY_KEY is configured"
                );
                return LinkEnd::Revoked;
            }
            SessionEnd::Stopped => return LinkEnd::Stopped,
            SessionEnd::Retry { greeted: true } => attempt = 0,
            SessionEnd::Retry { greeted: false } => {}
        }
        let wait = backoff.delay(attempt);
        attempt = attempt.saturating_add(1);
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            () = stop.cancelled() => return LinkEnd::Stopped,
        }
    }
}

/// The TLS of the link: the webpki roots, so it does not depend on what the host has installed,
/// and ring named, so no feature unification can swap the provider.
fn tls_config() -> Result<Arc<rustls::ClientConfig>, rustls::Error> {
    let roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()?
    .with_root_certificates(roots)
    .with_no_client_auth();
    Ok(Arc::new(config))
}

async fn session(
    config: &RelayConfig,
    app: &AppState,
    tls: &Arc<rustls::ClientConfig>,
    stop: &CancellationToken,
) -> SessionEnd {
    let socket = tokio::select! {
        dialled = dial(config, tls) => match dialled {
            Ok(socket) => socket,
            Err(why) => {
                tracing::warn!(%why, "cannot link to the relay; trying again");
                return SessionEnd::Retry { greeted: false };
            }
        },
        () = stop.cancelled() => return SessionEnd::Stopped,
    };
    let (mut sink, mut stream) = socket.split();
    let hello = LinkKind::Hello {
        version: LINK_PROTOCOL_VERSION,
    };
    if send(&mut sink, CONTROL_STREAM, hello).await.is_err() {
        return SessionEnd::Retry { greeted: false };
    }
    let answer = tokio::select! {
        answer = tokio::time::timeout(HELLO_TIMEOUT, next(&mut stream)) => answer,
        () = stop.cancelled() => {
            close(&mut sink, CLOSE_GOING_AWAY, "gateway stopping").await;
            return SessionEnd::Stopped;
        }
    };
    match answer {
        Ok(Read::Frame(LinkFrame {
            stream: CONTROL_STREAM,
            kind: LinkKind::Hello { version },
        })) if version == LINK_PROTOCOL_VERSION => {}
        Ok(Read::Closed(code)) => return closed(code, false),
        Ok(Read::Frame(_)) => {
            close(&mut sink, CLOSE_PROTOCOL_ERROR, "expected hello").await;
            return SessionEnd::Retry { greeted: false };
        }
        Ok(Read::Bad(code, why)) => {
            close(&mut sink, code, why).await;
            return SessionEnd::Retry { greeted: false };
        }
        Err(_) => {
            tracing::warn!("the relay did not answer the hello in time; trying again");
            return SessionEnd::Retry { greeted: false };
        }
    }
    tracing::info!(relay = config.url(), "linked to the relay");
    serve(app, &mut sink, &mut stream, stop).await
}

/// The session after the hellos, until it ends.
async fn serve(
    app: &AppState,
    sink: &mut Sink,
    stream: &mut Stream,
    stop: &CancellationToken,
) -> SessionEnd {
    let gone = SessionEnd::Retry { greeted: true };
    let mut ping = tokio::time::interval_at(Instant::now() + PING_EVERY, PING_EVERY);
    let mut heard = Instant::now();
    let mut nonce: u64 = 0;
    loop {
        let read = tokio::select! {
            read = next(stream) => read,
            _ = ping.tick() => {
                if heard.elapsed() > SILENCE {
                    tracing::warn!("the relay went silent; linking again");
                    return gone;
                }
                nonce = nonce.wrapping_add(1);
                if send(sink, CONTROL_STREAM, LinkKind::Ping { nonce }).await.is_err() {
                    return gone;
                }
                continue;
            }
            () = stop.cancelled() => {
                close(sink, CLOSE_GOING_AWAY, "gateway stopping").await;
                return SessionEnd::Stopped;
            }
        };
        heard = Instant::now();
        let frame = match read {
            Read::Frame(frame) => frame,
            Read::Bad(code, why) => {
                tracing::warn!(
                    why,
                    "the relay sent a frame the link does not carry; linking again"
                );
                close(sink, code, why).await;
                return gone;
            }
            Read::Closed(code) => return closed(code, true),
        };
        if handle(app, sink, frame).await.is_err() {
            return gone;
        }
    }
}

/// Acts on one frame of the relay. `Err` when the socket can no longer be written.
async fn handle(app: &AppState, sink: &mut Sink, frame: LinkFrame) -> Result<(), ()> {
    match (frame.stream, frame.kind) {
        (CONTROL_STREAM, LinkKind::Event(event)) => {
            let id = event.id.clone();
            if ingress::take(app, event).await {
                send(sink, CONTROL_STREAM, LinkKind::Ack { id }).await?;
            }
            Ok(())
        }
        (CONTROL_STREAM, LinkKind::Ping { nonce }) => {
            send(sink, CONTROL_STREAM, LinkKind::Pong { nonce }).await
        }
        // Not acked and not sent again: a change that could not be applied here shows as
        // `not_bound` on the next call about the binding.
        (
            CONTROL_STREAM,
            LinkKind::Unbound {
                provider,
                tenant,
                external_id,
                reason,
            },
        ) => {
            let applied = apply_unbound(app, &provider, &tenant, &external_id, reason).await;
            if let Err(error) = applied {
                tracing::warn!(%error, %provider, ?reason, "could not apply a binding change of the relay");
            }
            Ok(())
        }
        // The gateway serves no tunnelled route yet.
        (stream, LinkKind::Open { .. }) if stream != CONTROL_STREAM => {
            let reason = CloseReason::UnknownRoute;
            send(sink, stream, LinkKind::Close { reason }).await
        }
        _ => Ok(()),
    }
}

async fn dial(config: &RelayConfig, tls: &Arc<rustls::ClientConfig>) -> Result<Socket, String> {
    let mut request = config
        .link_url()
        .into_client_request()
        .map_err(|error| error.to_string())?;
    let mut bearer = HeaderValue::from_str(&format!("Bearer {}", config.key().expose()))
        .map_err(|_| "the relay key is not a usable header value".to_owned())?;
    bearer.set_sensitive(true);
    request.headers_mut().insert(header::AUTHORIZATION, bearer);
    let mut limits = WebSocketConfig::default();
    limits.max_message_size = Some(MAX_LINK_FRAME_BYTES);
    limits.max_frame_size = Some(MAX_LINK_FRAME_BYTES);
    let connector = Connector::Rustls(tls.clone());
    let dialling = connect_async_tls_with_config(request, Some(limits), true, Some(connector));
    match tokio::time::timeout(CONNECT_TIMEOUT, dialling).await {
        Err(_) => Err("the relay did not answer in time".to_owned()),
        Ok(Ok((socket, _))) => Ok(socket),
        Ok(Err(tungstenite::Error::Http(answer)))
            if answer.status() == StatusCode::UNAUTHORIZED =>
        {
            tracing::error!("the relay refused this gateway's key");
            Err("the relay answered 401".to_owned())
        }
        Ok(Err(error)) => Err(error.to_string()),
    }
}

/// The next frame of the relay. Cancel-safe: it awaits only the stream's own `next`.
async fn next(stream: &mut Stream) -> Read {
    loop {
        match stream.next().await {
            Some(Ok(Message::Text(text))) => {
                return match decode_frame(text.as_str()) {
                    Ok(frame) => Read::Frame(frame),
                    Err(FrameError::TooLarge(_)) => {
                        Read::Bad(CLOSE_TOO_BIG, "link frame larger than 8 MiB")
                    }
                    Err(FrameError::Invalid(_)) => {
                        Read::Bad(CLOSE_INVALID_DATA, "unreadable link frame")
                    }
                };
            }
            Some(Ok(Message::Binary(_))) => {
                return Read::Bad(CLOSE_UNSUPPORTED_DATA, "the link carries text frames only");
            }
            Some(Ok(Message::Close(frame))) => {
                return Read::Closed(frame.map(|frame| u16::from(frame.code)));
            }
            Some(Err(tungstenite::Error::Capacity(_))) => {
                return Read::Bad(CLOSE_TOO_BIG, "link frame larger than 8 MiB");
            }
            Some(Err(_)) | None => return Read::Closed(None),
            // The socket answers pings by itself.
            Some(Ok(_)) => {}
        }
    }
}

fn closed(code: Option<u16>, greeted: bool) -> SessionEnd {
    match code {
        Some(CLOSE_KEY_REVOKED) => SessionEnd::Revoked,
        Some(CLOSE_UNSUPPORTED_VERSION) => {
            tracing::error!(
                "the relay does not speak this gateway's link version; one of them needs an update"
            );
            SessionEnd::Retry { greeted }
        }
        code => {
            tracing::info!(?code, "the relay link ended; linking again");
            SessionEnd::Retry { greeted }
        }
    }
}

async fn send(sink: &mut Sink, stream: u32, kind: LinkKind) -> Result<(), ()> {
    let text = match encode_frame(&LinkFrame { stream, kind }) {
        Ok(text) => text,
        Err(error) => {
            // Only what the gateway itself writes goes through here, and none of it is large.
            tracing::error!(%error, "cannot write a link frame");
            return Ok(());
        }
    };
    sink.send(Message::text(text)).await.map_err(|_| ())
}

async fn close(sink: &mut Sink, code: u16, reason: &'static str) {
    let frame = CloseFrame {
        code: CloseCode::from(code),
        reason: Utf8Bytes::from_static(reason),
    };
    let _ = sink.send(Message::Close(Some(frame))).await;
}
