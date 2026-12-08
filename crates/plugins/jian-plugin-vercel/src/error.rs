//! Errors returned while validating inputs or talking to Vercel.

use thiserror::Error;

#[derive(Debug, Error)]
pub(crate) enum VercelError {
    #[error("{0}")]
    Input(&'static str),
    #[error("Vercel is unavailable; try again later")]
    Unavailable,
    #[error("Vercel refused the request ({0})")]
    Status(u16),
    #[error("Vercel returned an invalid response")]
    Response,
}

impl From<VercelError> for jian_plugin_api::ToolError {
    fn from(error: VercelError) -> Self {
        Self::new(error.to_string())
    }
}
