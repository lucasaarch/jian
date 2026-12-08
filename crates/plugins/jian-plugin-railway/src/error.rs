//! Errors that are safe to show without exposing Railway credentials.

use thiserror::Error;

#[derive(Debug, Error)]
pub(crate) enum RailwayError {
    #[error("{0}")]
    Input(&'static str),
    #[error("Railway could not be reached; try again later")]
    Unavailable,
    #[error("Railway rejected the request (HTTP {0})")]
    Status(u16),
    #[error("Railway returned an invalid response")]
    Response,
    #[error("Railway reported an API error: {0}")]
    Api(String),
}

impl From<RailwayError> for jian_plugin_api::ToolError {
    fn from(error: RailwayError) -> Self {
        Self::new(error.to_string())
    }
}
