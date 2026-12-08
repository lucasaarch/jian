//! Errors that never include the Graph bearer token.

use jian_plugin_api::{PluginError, ToolError};

/// Why a Teams operation could not complete.
#[derive(Debug, thiserror::Error)]
pub enum TeamsError {
    /// An input did not fit the bounded request shape.
    #[error("{0}")]
    Input(&'static str),
    /// Microsoft Graph rejected the call.
    #[error("Microsoft Graph answered with HTTP {0}")]
    Status(u16),
    /// The response was too large or was not JSON.
    #[error("Microsoft Graph returned an unreadable response")]
    Response,
    /// Jian could not make the outbound request.
    #[error("Microsoft Graph could not be reached")]
    Transport,
    /// The host refused or failed a request.
    #[error(transparent)]
    Host(#[from] PluginError),
}

impl From<TeamsError> for ToolError {
    fn from(error: TeamsError) -> Self {
        Self::new(error.to_string())
    }
}
