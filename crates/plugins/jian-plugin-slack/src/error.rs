//! Errors returned while validating inputs or talking to Slack.

use thiserror::Error;

#[derive(Debug, Error)]
pub(crate) enum SlackError {
    #[error("{0}")]
    Input(&'static str),
    #[error("Slack is unavailable; try again later")]
    Unavailable,
    #[error("Slack refused the request: {0}")]
    Api(String),
    #[error("Slack returned an invalid response")]
    Response,
}

impl From<SlackError> for jian_plugin_api::ToolError {
    fn from(error: SlackError) -> Self {
        Self::new(error.to_string())
    }
}
