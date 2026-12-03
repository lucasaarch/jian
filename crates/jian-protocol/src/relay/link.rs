//! The framing of the gateway's one outbound WebSocket to the relay.
//!
//! The gateway opens `wss://<relay>`[`LINK_PATH`] with the relay key in the upgrade's
//! `Authorization: Bearer` header; the relay answers 401 to a key it does not know. Every
//! message is one text frame holding one [`LinkFrame`] as JSON, at most [`MAX_LINK_FRAME_BYTES`]
//! long.
//!
//! # Rules
//!
//! - [`LinkKind::Hello`] is the first frame of each side: the gateway sends it, the relay answers
//!   with its own, or closes with [`CLOSE_UNSUPPORTED_VERSION`]. Any other first frame is a
//!   protocol error and the receiver closes the socket.
//! - [`CONTROL_STREAM`] (0) carries the connection itself: hello, keep-alive, relay events and
//!   their acks, and [`LinkKind::Unbound`]. It never carries [`LinkKind::Data`],
//!   [`LinkKind::Open`] or [`LinkKind::Close`].
//! - Any other stream id belongs to one tunnelled connection. Only the relay opens streams, with
//!   [`LinkKind::Open`]; it allocates the id and never reuses one within a link. The gateway
//!   never opens a stream. Either side ends one with [`LinkKind::Close`]; its bytes travel as
//!   [`LinkKind::Data`].
//! - The enum is exhaustive on purpose: a new kind is a deliberate change that bumps
//!   [`LINK_PROTOCOL_VERSION`]. Version 1 is unreleased, so the wire may still change until the
//!   first release without a bump; the rule applies from then on.
//! - [`LinkFrame`] flattens [`LinkKind`] next to `stream`, and the kind is tagged by `type`. So
//!   no variant may have a field named `stream` or `type`: serde would silently let one shadow
//!   the other.

use std::fmt;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{ProviderId, REDACTED};

/// Where the gateway connects, under the relay's base URL.
pub const LINK_PATH: &str = "/v1/link";

/// Bumped on any change a peer of the other version would misread.
pub const LINK_PROTOCOL_VERSION: u32 = 1;

/// The largest text frame either side sends, in bytes. A longer one is a protocol error and the
/// receiver closes the socket (code 1009). It is sized so one event with a body of
/// [`MAX_EVENT_BODY_BYTES`] fits in one frame, base64 and envelope included.
pub const MAX_LINK_FRAME_BYTES: usize = 8 * 1024 * 1024;

/// The most body bytes one [`RelayEvent`] carries. Base64 makes it a third larger on the wire
/// (about 6.7 MiB at the limit), which leaves about 1 MiB under [`MAX_LINK_FRAME_BYTES`] for the
/// headers and the envelope: one event is one frame, never chunked. The relay refuses a webhook
/// with a larger body, and a frame whose body decodes to more does not deserialize.
pub const MAX_EVENT_BODY_BYTES: usize = 5 * 1024 * 1024;

/// The most bytes one [`LinkKind::Data`] frame carries, before base64. A frame with more does
/// not deserialize.
pub const MAX_DATA_CHUNK_BYTES: usize = 256 * 1024;

/// The stream of the connection itself.
pub const CONTROL_STREAM: u32 = 0;

/// Close code: the peer's [`LINK_PROTOCOL_VERSION`] is not one this side serves.
pub const CLOSE_UNSUPPORTED_VERSION: u16 = 4001;
/// Close code: the relay key was revoked while connected. The gateway must not reconnect with
/// that key: the relay would refuse it, so the gateway reports the key as unusable until a new
/// one is configured.
pub const CLOSE_KEY_REVOKED: u16 = 4003;

/// One message on the link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
pub struct LinkFrame {
    /// The stream this frame belongs to; [`CONTROL_STREAM`] for the connection itself.
    pub stream: u32,
    /// What the frame says.
    #[serde(flatten)]
    pub kind: LinkKind,
}

/// What a [`LinkFrame`] says. Its `Debug` prints the length of tunnelled bytes, never the bytes.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum LinkKind {
    /// First message of each side, on [`CONTROL_STREAM`].
    Hello {
        /// The [`LINK_PROTOCOL_VERSION`] the sender speaks.
        version: u32,
    },
    /// Keep-alive on [`CONTROL_STREAM`]; the peer answers [`LinkKind::Pong`].
    Ping {
        /// Echoed back by the pong.
        #[ts(type = "number")]
        nonce: u64,
    },
    /// The answer to a [`LinkKind::Ping`].
    Pong {
        /// The nonce of the ping it answers.
        #[ts(type = "number")]
        nonce: u64,
    },
    /// A provider event, relay to gateway, on [`CONTROL_STREAM`].
    Event(RelayEvent),
    /// The gateway has queued the event, gateway to relay, on [`CONTROL_STREAM`].
    Ack {
        /// [`RelayEvent::id`].
        id: String,
    },
    /// A binding changed, relay to gateway, on [`CONTROL_STREAM`]. It is the relay's own
    /// authoritative signal, sent for instance after an admin unbind or a revoked key; a
    /// provider's lifecycle webhooks may also arrive as plain [`LinkKind::Event`]s. It is not
    /// acked and not redelivered. The gateway acts on the [`UnboundReason`]: it deletes the
    /// account, marks it inert, or revives it.
    Unbound {
        /// The provider of the binding.
        provider: ProviderId,
        /// The tenant the binding was for.
        tenant: String,
        /// The binding's external id.
        external_id: String,
        /// What happened to it.
        reason: UnboundReason,
    },
    /// A new tunnelled connection, relay to gateway. The frame's stream id is the new
    /// connection's.
    Open {
        /// What the relay says the connection is for, as the gateway's route names it.
        route: String,
    },
    /// Bytes of a tunnelled connection, either way, at most [`MAX_DATA_CHUNK_BYTES`].
    Data {
        /// The bytes, base64 on the wire.
        #[serde(with = "data_chunk")]
        #[ts(type = "string")]
        data: Vec<u8>,
    },
    /// A tunnelled connection ended, either way.
    Close {
        /// Why it ended.
        reason: CloseReason,
    },
}

impl fmt::Debug for LinkKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Hello { version } => f.debug_struct("Hello").field("version", version).finish(),
            Self::Ping { nonce } => f.debug_struct("Ping").field("nonce", nonce).finish(),
            Self::Pong { nonce } => f.debug_struct("Pong").field("nonce", nonce).finish(),
            Self::Event(event) => f.debug_tuple("Event").field(event).finish(),
            Self::Ack { id } => f.debug_struct("Ack").field("id", id).finish(),
            Self::Unbound {
                provider,
                tenant,
                external_id,
                reason,
            } => f
                .debug_struct("Unbound")
                .field("provider", provider)
                .field("tenant", tenant)
                .field("external_id", external_id)
                .field("reason", reason)
                .finish(),
            Self::Open { route } => f.debug_struct("Open").field("route", route).finish(),
            Self::Data { data } => f
                .debug_struct("Data")
                .field("data_len", &data.len())
                .finish(),
            Self::Close { reason } => f.debug_struct("Close").field("reason", reason).finish(),
        }
    }
}

/// What happened to a binding, as [`LinkKind::Unbound`] says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "snake_case")]
pub enum UnboundReason {
    /// The provider says the thing was removed on its side (an uninstall): delete the account.
    Removed,
    /// Access was revoked, by the provider or the person: delete the account.
    Revoked,
    /// The relay removed the binding (an admin unbind, a revoked key): delete the account.
    Unbound,
    /// The provider suspended it: mark the account inert, keep it.
    Suspended,
    /// The provider lifted a suspension: revive the account.
    Resumed,
}

/// Why a tunnelled connection ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "snake_case")]
pub enum CloseReason {
    /// Either side finished it.
    Normal,
    /// The gateway does not serve the route the relay opened.
    UnknownRoute,
    /// The gateway has no room for another connection.
    Busy,
    /// Something broke.
    Failed,
}

/// A provider event as the relay delivers it, one copy per bound tenant.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
pub struct RelayEvent {
    /// The relay's id for this copy; the ack names it.
    pub id: String,
    /// The provider the event came from: the id the relay keys its app configuration by.
    pub provider: ProviderId,
    /// The tenant this copy is for.
    pub tenant: String,
    /// The provider's request headers, as received, in order.
    #[ts(type = "Array<[string, string]>")]
    pub headers: Vec<(String, String)>,
    /// The provider's request body, byte for byte as received, at most
    /// [`MAX_EVENT_BODY_BYTES`]. Base64 on the wire.
    #[serde(with = "event_body")]
    #[ts(type = "string")]
    pub body: Vec<u8>,
}

/// Header names whose values `Debug` hides: a signature or a credential may ride in any of them.
fn is_secret_header(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    ["signature", "token", "secret", "auth", "key"]
        .iter()
        .any(|word| name.contains(word))
}

impl fmt::Debug for RelayEvent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let headers: Vec<(&str, &str)> = self
            .headers
            .iter()
            .map(|(name, value)| {
                let value = if is_secret_header(name) {
                    REDACTED
                } else {
                    value
                };
                (name.as_str(), value)
            })
            .collect();
        f.debug_struct("RelayEvent")
            .field("id", &self.id)
            .field("provider", &self.provider)
            .field("tenant", &self.tenant)
            .field("headers", &headers)
            .field("body_len", &self.body.len())
            .finish()
    }
}

/// Why a frame could not be written or read.
#[derive(Debug)]
pub enum FrameError {
    /// The frame is longer than [`MAX_LINK_FRAME_BYTES`].
    TooLarge(usize),
    /// The frame is not a valid [`LinkFrame`].
    Invalid(serde_json::Error),
}

impl fmt::Display for FrameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooLarge(n) => {
                write!(f, "link frame of {n} bytes exceeds {MAX_LINK_FRAME_BYTES}")
            }
            Self::Invalid(e) => write!(f, "invalid link frame: {e}"),
        }
    }
}

impl std::error::Error for FrameError {}

/// The text of a frame, refused when it would pass [`MAX_LINK_FRAME_BYTES`].
pub fn encode_frame(frame: &LinkFrame) -> Result<String, FrameError> {
    let text = serde_json::to_string(frame).map_err(FrameError::Invalid)?;
    if text.len() > MAX_LINK_FRAME_BYTES {
        return Err(FrameError::TooLarge(text.len()));
    }
    Ok(text)
}

/// The frame a text holds, refused when it passes [`MAX_LINK_FRAME_BYTES`].
pub fn decode_frame(text: &str) -> Result<LinkFrame, FrameError> {
    if text.len() > MAX_LINK_FRAME_BYTES {
        return Err(FrameError::TooLarge(text.len()));
    }
    serde_json::from_str(text).map_err(FrameError::Invalid)
}

/// Bytes as standard base64 in JSON, refused on read when they pass `max` once decoded. The
/// text's length is checked before anything is decoded.
fn read_base64<'de, D: serde::Deserializer<'de>>(d: D, max: usize) -> Result<Vec<u8>, D::Error> {
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD;

    let text = String::deserialize(d)?;
    if text.len() > max.div_ceil(3) * 4 {
        return Err(serde::de::Error::custom(format!(
            "more than {max} bytes of base64"
        )));
    }
    let bytes = STANDARD.decode(text).map_err(serde::de::Error::custom)?;
    if bytes.len() > max {
        return Err(serde::de::Error::custom(format!("more than {max} bytes")));
    }
    Ok(bytes)
}

fn write_base64<S: serde::Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD;

    s.serialize_str(&STANDARD.encode(bytes))
}

/// An event body: base64, at most [`MAX_EVENT_BODY_BYTES`].
mod event_body {
    use super::{MAX_EVENT_BODY_BYTES, read_base64, write_base64};

    pub fn serialize<S: serde::Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        write_base64(bytes, s)
    }

    pub fn deserialize<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        read_base64(d, MAX_EVENT_BODY_BYTES)
    }
}

/// A tunnel chunk: base64, at most [`MAX_DATA_CHUNK_BYTES`].
mod data_chunk {
    use super::{MAX_DATA_CHUNK_BYTES, read_base64, write_base64};

    pub fn serialize<S: serde::Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        write_base64(bytes, s)
    }

    pub fn deserialize<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        read_base64(d, MAX_DATA_CHUNK_BYTES)
    }
}
