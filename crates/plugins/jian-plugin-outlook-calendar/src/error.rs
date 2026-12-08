//! Outlook Calendar errors that never disclose credentials.

use jian_plugin_api::{PluginError, ToolError};

/// Why an Outlook Calendar operation failed.
#[derive(Debug, thiserror::Error)]
pub enum CalendarError {
    /// Account settings or stored credentials could not be read.
    #[error("the Outlook Calendar account is not set up correctly: {0}")]
    Config(&'static str),
    /// A tool input is missing or invalid.
    #[error("{0}")]
    Input(String),
    /// Microsoft access expired and the account must be connected again.
    #[error("the Outlook Calendar account needs to sign in again; reconnect it through Jian")]
    NeedsLogin,
    /// Microsoft Graph refused the request.
    #[error("Microsoft Graph answered {status}: {message}")]
    Api { status: u16, message: String },
    /// The host or relay request failed.
    #[error("could not reach Microsoft Graph: {0}")]
    Transport(String),
    /// Jian refused or failed a host request.
    #[error(transparent)]
    Host(#[from] PluginError),
}

impl From<CalendarError> for ToolError {
    fn from(error: CalendarError) -> Self {
        Self::new(error.to_string())
    }
}
