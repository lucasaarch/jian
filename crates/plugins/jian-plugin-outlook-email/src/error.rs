use jian_plugin_api::{HostError, PluginError, ToolError};

/// Failures returned by Microsoft Graph or by the plugin's input checks.
#[derive(Debug, thiserror::Error)]
pub enum OutlookError {
    /// A request parameter did not meet the tool's bounds.
    #[error("{0}")]
    Input(String),
    /// Jian could not provide a usable token.
    #[error("{0}")]
    Auth(String),
    /// The Graph request failed.
    #[error("{0}")]
    Api(String),
    /// Jian refused a host operation.
    #[error(transparent)]
    Host(#[from] PluginError),
}

impl From<OutlookError> for ToolError {
    fn from(error: OutlookError) -> Self {
        ToolError::new(error.to_string())
    }
}

/// A person-readable failure from the relay.
pub(crate) fn refused(message: impl Into<String>) -> PluginError {
    PluginError::Host(HostError::Refused(message.into()))
}
