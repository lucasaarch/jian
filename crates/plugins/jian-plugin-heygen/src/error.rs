//! Errors returned while validating inputs or calling `HeyGen`.

use thiserror::Error;

#[derive(Debug, Error)]
pub(crate) enum HeyGenError {
    #[error("{0}")]
    Input(&'static str),
    #[error("HeyGen is unavailable; try again later")]
    Unavailable,
    #[error("HeyGen refused the request ({0})")]
    Status(u16),
    #[error("HeyGen returned an invalid response")]
    Response,
}

impl From<HeyGenError> for jian_plugin_api::ToolError {
    fn from(error: HeyGenError) -> Self {
        Self::new(error.to_string())
    }
}
