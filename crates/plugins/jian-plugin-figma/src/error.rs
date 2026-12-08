//! Figma errors that never include a credential or response body.

use jian_plugin_api::ToolError;

/// Why a Figma API operation failed.
#[derive(Debug, thiserror::Error)]
pub enum FigmaError {
    /// An identifier, limit or comment is invalid.
    #[error("{0}")]
    Input(&'static str),
    /// The Figma API refused or could not complete the request.
    #[error("Figma returned HTTP {0}")]
    Status(u16),
    /// A response was too large or not valid JSON.
    #[error("Figma returned an unreadable or oversized response")]
    Response,
    /// The host could not make the HTTP request.
    #[error("could not reach Figma")]
    Unavailable,
}

impl From<FigmaError> for ToolError {
    fn from(error: FigmaError) -> Self {
        Self::new(error.to_string())
    }
}
