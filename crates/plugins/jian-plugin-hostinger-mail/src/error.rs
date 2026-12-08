//! Hostinger Mail errors without response bodies, mailbox contents, or credentials.

use jian_plugin_api::{PluginError, ToolError};

/// Why a Hostinger Mail request failed.
#[derive(Debug, thiserror::Error)]
pub enum MailError {
    /// Tool input did not meet the API's bounded requirements.
    #[error("{0}")]
    Input(&'static str),
    /// The Hostinger Mail API returned a status that was not successful.
    #[error("Hostinger Mail returned HTTP {0}")]
    Status(u16),
    /// The host's HTTP door could not complete the request.
    #[error("Hostinger Mail could not be reached")]
    Unavailable,
    /// The response was too large or did not match JSON expected by the API.
    #[error("Hostinger Mail returned an unreadable response")]
    Response,
    /// Jian refused or failed a host request.
    #[error(transparent)]
    Host(#[from] PluginError),
}

impl From<MailError> for ToolError {
    fn from(error: MailError) -> Self {
        Self::new(error.to_string())
    }
}
