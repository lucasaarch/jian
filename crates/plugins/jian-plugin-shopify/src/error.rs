//! Errors from Shopify inputs and the Admin GraphQL API.

use thiserror::Error;

#[derive(Debug, Error)]
pub(crate) enum ShopifyError {
    #[error("the Shopify account has an invalid store domain")]
    Domain,
    #[error("{0}")]
    Input(&'static str),
    #[error("Shopify is unavailable; try again later")]
    Unavailable,
    #[error("Shopify refused the request ({0})")]
    Status(u16),
    #[error("Shopify returned an invalid or oversized response")]
    Response,
    #[error("Shopify reported an API or access-scope error")]
    Api,
}

impl From<ShopifyError> for jian_plugin_api::ToolError {
    fn from(error: ShopifyError) -> Self {
        Self::new(error.to_string())
    }
}
