//! Shopify Admin GraphQL requests through Jian's host HTTP capability.

use jian_plugin_api::{AccountContext, AccountRef, HttpRequest, Secret};
use serde_json::{Value, json};

use crate::error::ShopifyError;

/// Shopify releases Admin GraphQL versions quarterly; the URL uses one supported stable version.
pub(crate) const API_VERSION: &str = "2026-10";
const MAX_RESPONSE: usize = 1_000_000;
pub(crate) const SHOP_QUERY: &str = "query JianShop { shop { id name myshopifyDomain primaryDomain { host } currencyCode plan { publicDisplayName } } }";

pub(crate) fn shop_domain(input: &str) -> Option<String> {
    let domain = input.trim().trim_end_matches('.').to_ascii_lowercase();
    let host = domain.strip_suffix(".myshopify.com")?;
    if host.is_empty()
        || host.len() > 63
        || host.starts_with('-')
        || host.ends_with('-')
        || !host
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    {
        return None;
    }
    Some(domain)
}

pub(crate) fn domain_from_account(account: &AccountRef) -> Result<String, ShopifyError> {
    account
        .config
        .get("shopDomain")
        .and_then(Value::as_str)
        .and_then(shop_domain)
        .ok_or(ShopifyError::Domain)
}

pub(crate) async fn graphql(
    ctx: &AccountContext<'_>,
    domain: &str,
    token: &Secret,
    query: &str,
    variables: Value,
) -> Result<Value, ShopifyError> {
    let domain = shop_domain(domain).ok_or(ShopifyError::Domain)?;
    let body = serde_json::to_vec(&json!({"query": query, "variables": variables}))
        .map_err(|_| ShopifyError::Response)?;
    let response = ctx
        .http(HttpRequest {
            method: "POST".to_owned(),
            url: format!("https://{domain}/admin/api/{API_VERSION}/graphql.json"),
            headers: vec![
                (
                    "x-shopify-access-token".to_owned(),
                    token.expose().to_owned(),
                ),
                ("content-type".to_owned(), "application/json".to_owned()),
                ("accept".to_owned(), "application/json".to_owned()),
            ],
            body: Some(body),
        })
        .await
        .map_err(|_| ShopifyError::Unavailable)?;
    if response.body.len() > MAX_RESPONSE {
        return Err(ShopifyError::Response);
    }
    if !(200..300).contains(&response.status) {
        return Err(ShopifyError::Status(response.status));
    }
    let answer: Value =
        serde_json::from_slice(&response.body).map_err(|_| ShopifyError::Response)?;
    if answer
        .get("errors")
        .is_some_and(|errors| errors.as_array().is_none_or(|errors| !errors.is_empty()))
    {
        return Err(ShopifyError::Api);
    }
    answer.get("data").cloned().ok_or(ShopifyError::Response)
}
