//! Errors returned while validating inputs or calling Higgsfield.

use thiserror::Error;

#[derive(Debug, Error)]
pub(crate) enum HiggsfieldError {
    #[error("{0}")]
    Input(&'static str),
    #[error("Higgsfield is unavailable; try again later")]
    Unavailable,
    #[error("Higgsfield refused the request ({0})")]
    Status(u16),
    #[error("Higgsfield returned an invalid response")]
    Response,
}

impl From<HiggsfieldError> for jian_plugin_api::ToolError {
    fn from(error: HiggsfieldError) -> Self {
        Self::new(error.to_string())
    }
}
