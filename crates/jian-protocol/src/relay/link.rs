//! The framing of the gateway's one outbound WebSocket to the relay.
//!
//! The gateway opens `wss://<relay>`[`LINK_PATH`] with the relay key in the upgrade's
//! `Authorization: Bearer` header; the relay answers 401 to a key it does not know. Every
//! message is one text frame holding one [`LinkFrame`] as JSON, at most [`MAX_LINK_FRAME_BYTES`]
//! long. The gateway sends [`LinkKind::Hello`] first and the relay answers with its own, or
//! closes with [`CLOSE_UNSUPPORTED_VERSION`].
//!
//! The socket is multiplexed. [`CONTROL_STREAM`] (0) carries the connection itself: hello,
//! keep-alive, relay events and their acks. Any other stream id belongs to one tunnelled
//! connection that the relay opens with [`LinkKind::Open`] and either side ends with
//! [`LinkKind::Close`]; its bytes travel as [`LinkKind::Data`]. The enum is exhaustive on
//! purpose: a new kind is a deliberate change that bumps [`LINK_PROTOCOL_VERSION`].

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::relay::RelayRefusal;

/// Where the gateway connects, under the relay's base URL.
pub const LINK_PATH: &str = "/v1/link";

/// Bumped on any change a peer of the other version would misread.
pub const LINK_PROTOCOL_VERSION: u32 = 1;

/// The largest text frame either side sends, in bytes: sized so one maximal event fits in one frame. A longer one is a protocol error and
/// the receiver closes the socket (code 1009).
pub const MAX_LINK_FRAME_BYTES: usize = 8 * 1024 * 1024;

/// The most body bytes one [`RelayEvent`] carries. Base64 makes it a third larger on the wire
/// (about 6.7 MiB at the limit), which leaves about 1 MiB under [`MAX_LINK_FRAME_BYTES`] for the
/// headers and the envelope: one event is one frame, never chunked. The relay
/// refuses a webhook with a larger body.
pub const MAX_EVENT_BODY_BYTES: usize = 5 * 1024 * 1024;

/// The most bytes one [`LinkKind::Data`] frame carries, before base64.
pub const MAX_DATA_CHUNK_BYTES: usize = 256 * 1024;

/// The stream of the connection itself.
pub const CONTROL_STREAM: u32 = 0;

/// Close code: the peer's [`LINK_PROTOCOL_VERSION`] is not one this side serves.
pub const CLOSE_UNSUPPORTED_VERSION: u16 = 4001;
/// Close code: the relay key was revoked while connected.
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

/// What a [`LinkFrame`] says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(tag = "type", rename_all = "snake_case")]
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
    /// A new tunnelled connection, relay to gateway. The stream id is the new connection's.
    Open {
        /// What the relay says the connection is for, as the gateway's route names it.
        route: String,
    },
    /// Bytes of a tunnelled connection, either way, at most [`MAX_DATA_CHUNK_BYTES`].
    Data {
        /// The bytes, base64 on the wire.
        #[serde(with = "bytes_base64")]
        #[ts(type = "string")]
        data: Vec<u8>,
    },
    /// A tunnelled connection ended, either way.
    Close {
        /// Why it ended, when it was refused or failed.
        reason: Option<RelayRefusal>,
    },
}

/// A provider event as the relay delivers it, one copy per bound tenant.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
pub struct RelayEvent {
    /// The relay's id for this copy; the ack names it.
    pub id: String,
    /// The provider the event came from, as an opaque string: the id the relay keys its app
    /// configuration by.
    pub provider: String,
    /// The tenant this copy is for.
    pub tenant: String,
    /// The provider's request headers, as received, in order.
    #[ts(type = "Array<[string, string]>")]
    pub headers: Vec<(String, String)>,
    /// The provider's request body, byte for byte as received, at most
    /// [`MAX_EVENT_BODY_BYTES`]. Base64 on the wire.
    #[serde(with = "bytes_base64")]
    #[ts(type = "string")]
    pub body: Vec<u8>,
}

/// Why a frame could not be written or read.
#[derive(Debug)]
pub enum FrameError {
    /// The frame is longer than [`MAX_LINK_FRAME_BYTES`].
    TooLarge(usize),
    /// The frame is not a valid [`LinkFrame`].
    Invalid(serde_json::Error),
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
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

/// Bytes as standard base64 in JSON.
mod bytes_base64 {
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&STANDARD.encode(bytes))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let text = String::deserialize(d)?;
        STANDARD.decode(text).map_err(serde::de::Error::custom)
    }
}
