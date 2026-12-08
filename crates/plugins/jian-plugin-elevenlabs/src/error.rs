//! Safe errors for `ElevenLabs` API calls.

use thiserror::Error;

#[derive(Debug, Error)]
pub(crate) enum ElevenLabsError {
    #[error("{0}")]
    Input(&'static str),
    #[error("ElevenLabs is unavailable; try again later")]
    Unavailable,
    #[error("ElevenLabs refused the request ({0})")]
    Status(u16),
    #[error("ElevenLabs returned an invalid response")]
    Response,
}

impl From<ElevenLabsError> for jian_plugin_api::ToolError {
    fn from(error: ElevenLabsError) -> Self {
        Self::new(error.to_string())
    }
}
