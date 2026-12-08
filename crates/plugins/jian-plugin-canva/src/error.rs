//! Canva failures without access or refresh tokens.

use jian_plugin_api::{PluginError, ToolError};

/// Why a Canva operation failed.
#[derive(Debug, thiserror::Error)]
pub enum CanvaError {
    /// Stored account credentials could not be read.
    #[error("the Canva account is not set up correctly: {0}")]
    Config(&'static str),
    /// A tool argument is missing or invalid.
    #[error("{0}")]
    Input(String),
    /// Canva authorization expired or was revoked.
    #[error("the Canva account needs to sign in again")]
    NeedsLogin,
    /// Canva answered with an error.
    #[error("Canva answered {status}: {message}")]
    Api {
        /// HTTP status returned by Canva.
        status: u16,
        /// Bounded provider error text with credentials omitted.
        message: String,
    },
    /// The request could not reach Canva.
    #[error("could not reach Canva: {0}")]
    Transport(String),
    /// Jian refused or failed a host request.
    #[error(transparent)]
    Host(#[from] PluginError),
}

impl From<CanvaError> for ToolError {
    fn from(error: CanvaError) -> Self {
        Self::new(error.to_string())
    }
}
