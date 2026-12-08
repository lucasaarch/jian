//! Errors returned while validating inputs or talking to Notion.

use thiserror::Error;

#[derive(Debug, Error)]
pub(crate) enum NotionError {
    #[error("{0}")]
    Input(&'static str),
    #[error("Notion is unavailable; try again later")]
    Unavailable,
    #[error("Notion refused the request ({0})")]
    Status(u16),
    #[error("Notion returned an invalid response")]
    Response,
}

impl From<NotionError> for jian_plugin_api::ToolError {
    fn from(error: NotionError) -> Self {
        Self::new(error.to_string())
    }
}
