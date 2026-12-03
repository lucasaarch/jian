//! What an action came to, in the protocol's words.

use jian_protocol::machine::{ComputerErrorCode, ComputerOutcome, Delivery, Permission, Scale};
use serde_json::Value;

/// A failure, and whether any of it reached the screen. After `NotDelivered` the agent may send
/// the same action again; after `Uncertain` it has to look first.
#[derive(Debug, Clone, PartialEq)]
pub struct ActionError {
    /// What went wrong, in words an agent can act on.
    pub message: String,
    /// The class of failure.
    pub code: ComputerErrorCode,
    /// Whether any of the action reached the screen.
    pub delivery: Delivery,
    /// The OS permission that was missing, for a permission failure.
    pub permission: Option<Permission>,
}

impl ActionError {
    /// Refused before anything was sent to the screen.
    pub fn refused(message: impl Into<String>, code: ComputerErrorCode) -> Self {
        Self {
            message: message.into(),
            code,
            delivery: Delivery::NotDelivered,
            permission: None,
        }
    }

    /// Refused because the action's arguments do not make sense.
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::refused(message, ComputerErrorCode::InvalidArgs)
    }

    /// What is assumed of a failure nobody classified: the screen may have been touched.
    pub fn unclassified(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: ComputerErrorCode::Failed,
            delivery: Delivery::Uncertain,
            permission: None,
        }
    }

    /// The helper did not answer in time; the action may have been done.
    pub fn timeout(message: impl Into<String>) -> Self {
        Self {
            code: ComputerErrorCode::Timeout,
            ..Self::unclassified(message)
        }
    }

    /// What the helper said of its own failure. Anything it left out, or worded in a way this
    /// worker does not know, reads as the cautious case: failed, and maybe delivered.
    pub fn from_reply(reply: &Value, fallback: &str) -> Self {
        let field = |key: &str| reply.get(key).and_then(Value::as_str).unwrap_or_default();
        let code = match field("code") {
            "perm_denied" => ComputerErrorCode::PermDenied,
            "invalid_args" => ComputerErrorCode::InvalidArgs,
            "timeout" => ComputerErrorCode::Timeout,
            "policy_denied" => ComputerErrorCode::PolicyDenied,
            "screen_changed" => ComputerErrorCode::ScreenChanged,
            _ => ComputerErrorCode::Failed,
        };
        let delivery = match field("delivery") {
            "not_delivered" => Delivery::NotDelivered,
            _ => Delivery::Uncertain,
        };
        let permission = match field("permission") {
            "accessibility" => Some(Permission::Accessibility),
            "screen_recording" => Some(Permission::ScreenRecording),
            "elevation" => Some(Permission::Elevation),
            _ => None,
        };
        let message = Some(field("error"))
            .filter(|text| !text.is_empty())
            .unwrap_or(fallback);
        Self {
            message: message.to_owned(),
            code,
            delivery,
            permission,
        }
    }
}

/// An action that worked: a screenshot's JPEG travels as base64 in `stdout`, a note in `stderr`.
#[derive(Debug, Default)]
pub struct Done {
    /// The screenshot's width, in pixels.
    pub width_px: Option<u32>,
    /// The screenshot's height, in pixels.
    pub height_px: Option<u32>,
    /// How screenshot pixels map to display points.
    pub scale: Option<Scale>,
    /// The base64 JPEG of a screenshot, or nothing.
    pub stdout: String,
    /// A note for the agent, such as a locked screen.
    pub stderr: String,
    /// The screenshot is the picture the seat was last sent: `stdout` is left empty.
    pub unchanged: bool,
    /// What the action cost, for the worker's log.
    pub timings: Timings,
}

/// Where the time of an action went, in milliseconds, and the size of its picture: what the
/// measurements of `docs/cloud-control-plane/desktop/screen-measurements.md` read from the log.
/// The helper's own figures are absent when it did not send them.
#[derive(Debug, Default, Clone, Copy)]
pub struct Timings {
    /// Checking the screen's lock state, and waking it, before the action.
    pub prepare_ms: u64,
    /// The helper's requests of the action, the screenshot included.
    pub helper_ms: u64,
    /// The screenshot's requests alone.
    pub shot_ms: Option<u64>,
    /// Reading the display, in the helper.
    pub capture_ms: Option<u64>,
    /// Scaling and encoding the JPEG, in the helper.
    pub encode_ms: Option<u64>,
    /// Waiting for the screen to stop moving, in the helper.
    pub settle_ms: Option<u64>,
    /// The JPEG, before base64.
    pub jpeg_bytes: Option<u64>,
}

impl Timings {
    /// The figures as log fields; an absent one is left out.
    pub fn fields(&self) -> Vec<(&'static str, String)> {
        let some = |name, value: Option<u64>| value.map(|value| (name, value.to_string()));
        [
            Some(("prepareMs", self.prepare_ms.to_string())),
            Some(("helperMs", self.helper_ms.to_string())),
            some("shotMs", self.shot_ms),
            some("captureMs", self.capture_ms),
            some("encodeMs", self.encode_ms),
            some("settleMs", self.settle_ms),
            some("jpegBytes", self.jpeg_bytes),
        ]
        .into_iter()
        .flatten()
        .collect()
    }
}

/// Milliseconds, for a log.
pub fn millis(took: std::time::Duration) -> u64 {
    u64::try_from(took.as_millis()).unwrap_or(u64::MAX)
}

pub fn done_outcome(done: &Done) -> ComputerOutcome {
    ComputerOutcome {
        ok: true,
        width_px: done.width_px,
        height_px: done.height_px,
        scale: done.scale,
        unchanged: done.unchanged,
        ..ComputerOutcome::default()
    }
}

/// The agent reads `computer.error`; the log reads stderr. Both carry the message.
pub fn failed_outcome(error: &ActionError) -> ComputerOutcome {
    ComputerOutcome {
        ok: false,
        error: Some(error.message.clone()),
        code: Some(error.code),
        delivery: Some(error.delivery),
        permission: error.permission,
        ..ComputerOutcome::default()
    }
}
