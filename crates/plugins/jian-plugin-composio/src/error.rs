//! Diagnostics that can reach the owner or model without including remote text.

use jian_plugin_api::{HostError, PluginError, ToolError};

#[derive(Clone, Copy, Debug, thiserror::Error)]
pub(crate) enum Error {
    #[error("Enter a valid Composio project API key.")]
    Key,
    #[error("Jian could not generate an identity for the Composio account.")]
    Random,
    #[error("The Composio account settings are invalid. Connect Composio again.")]
    Config,
    #[error("This Composio connection attempt is missing or expired. Connect again.")]
    Pending,
    #[error("Jian could not save the Composio account. Try connecting again.")]
    Save,
    #[error("Jian could not read the Composio project API key. Check the account in Plugins.")]
    Vault,
    #[error("The Composio project API key was refused. Check the key and its session permissions.")]
    Auth,
    #[error("Jian could not reach Composio. Try again shortly.")]
    Transport,
    #[error("Composio returned HTTP {0}. Check the connection in Plugins and try again.")]
    Http(u16),
    #[error("Composio did not return a supported HTTPS session endpoint.")]
    Destination,
    #[error("The Composio session expired. Start a new run to reconnect the tools.")]
    Expired,
    #[error("Composio did not answer in time. Try again shortly.")]
    Timeout,
    #[error("Composio sent an invalid response.")]
    Protocol,
    #[error("Composio exceeded the response size limit.")]
    ResponseSize,
    #[error("Composio did not offer any compatible tools. Check the project settings.")]
    NoTools,
    #[error("Composio rejected the MCP request (code {0}).")]
    Rpc(i64),
    #[error("Composio reported a tool error. Check the tool arguments and the app connection.")]
    Execution,
    #[error("This Composio tool is no longer available for this account. Start a new run.")]
    Unavailable,
    #[error("Composio tool arguments must be a JSON object of at most 64 KiB.")]
    Arguments,
}

impl From<Error> for PluginError {
    fn from(error: Error) -> Self {
        HostError::Refused(error.to_string()).into()
    }
}

impl From<Error> for ToolError {
    fn from(error: Error) -> Self {
        Self::new(error.to_string())
    }
}
