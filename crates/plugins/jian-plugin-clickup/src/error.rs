//! Errors `ClickUp` can return to a person or an agent, without credentials.

use jian_plugin_api::{PluginError, ToolError};

/// Why a `ClickUp` operation failed.
#[derive(Debug, thiserror::Error)]
pub enum ClickUpError {
    /// The stored account configuration or credential is unreadable.
    #[error("the ClickUp account is not set up correctly: {0}")]
    Config(&'static str),
    /// A tool input is missing or invalid.
    #[error("{0}")]
    Input(String),
    /// The owner needs to authorize `ClickUp` again.
    #[error("the ClickUp account needs to sign in again")]
    NeedsLogin,
    /// `ClickUp` answered with an error.
    #[error("ClickUp answered {status}: {message}")]
    Api {
        /// The HTTP status code.
        status: u16,
        /// A bounded response message with the access token removed.
        message: String,
    },
    /// The request could not reach `ClickUp`.
    #[error("could not reach ClickUp: {0}")]
    Transport(String),
    /// Jian refused or failed a host request.
    #[error(transparent)]
    Host(#[from] PluginError),
}

impl From<ClickUpError> for ToolError {
    fn from(error: ClickUpError) -> Self {
        Self::new(error.to_string())
    }
}
