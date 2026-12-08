//! Bounded, read-only Shopify store, product, and order tools.

use jian_plugin_api::{AccountContext, Secret, ToolDef, ToolError};
use serde_json::{Value, json};

use crate::{api, error::ShopifyError};

const MAX_PAGE: u64 = 50;
const SHOP_QUERY: &str = "query JianShop { shop { id name myshopifyDomain primaryDomain { host } currencyCode plan { publicDisplayName } } }";
const PRODUCTS_QUERY: &str = "query JianProducts($first: Int!, $after: String, $query: String) { products(first: $first, after: $after, query: $query, sortKey: UPDATED_AT, reverse: true) { edges { cursor node { id title handle status vendor productType updatedAt totalInventory priceRangeV2 { minVariantPrice { amount currencyCode } maxVariantPrice { amount currencyCode } } } } pageInfo { hasNextPage endCursor } } }";
const ORDERS_QUERY: &str = "query JianOrders($first: Int!, $after: String, $query: String) { orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) { edges { cursor node { id name createdAt updatedAt displayFinancialStatus displayFulfillmentStatus totalPriceSet { shopMoney { amount currencyCode } } lineItems(first: 10) { edges { node { name quantity sku } } } } } pageInfo { hasNextPage endCursor } } }";

fn definition(name: &'static str, description: &'static str, schema: Value) -> ToolDef {
    ToolDef {
        name,
        description: description.to_owned(),
        input_schema: schema,
        read_only: true,
        machine: false,
        keywords: &[],
    }
}

pub(crate) fn defs() -> Vec<ToolDef> {
    vec![
        definition(
            "get_store",
            "Get this store's name, primary domain, currency, and Shopify plan.",
            json!({"type":"object","properties":{}}),
        ),
        definition(
            "list_products",
            "List up to 50 recently updated products. Use Shopify search syntax in query to filter and after to continue a page.",
            json!({"type":"object","properties":{"query":{"type":"string","maxLength":500},"limit":{"type":"integer","minimum":1,"maximum":50},"after":{"type":"string","maxLength":2048}}}),
        ),
        definition(
            "list_orders",
            "List up to 50 recent orders with status, totals and a short line-item summary. Customer contact and address data are excluded. Use Shopify search syntax in query and after for pagination.",
            json!({"type":"object","properties":{"query":{"type":"string","maxLength":500},"limit":{"type":"integer","minimum":1,"maximum":50},"after":{"type":"string","maxLength":2048}}}),
        ),
    ]
}

pub(crate) async fn call(
    ctx: &AccountContext<'_>,
    domain: &str,
    token: &Secret,
    tool: &str,
    input: &Value,
) -> Result<Value, ToolError> {
    let result = match tool {
        "get_store" => api::graphql(ctx, domain, token, SHOP_QUERY, json!({})).await?,
        "list_products" => {
            api::graphql(ctx, domain, token, PRODUCTS_QUERY, variables(input)?).await?
        }
        "list_orders" => api::graphql(ctx, domain, token, ORDERS_QUERY, variables(input)?).await?,
        _ => return Err(ToolError::new(format!("there is no Shopify tool `{tool}`"))),
    };
    Ok(result)
}

fn variables(input: &Value) -> Result<Value, ShopifyError> {
    let limit = match input.get("limit") {
        None => 20,
        Some(value) => value
            .as_u64()
            .filter(|value| (1..=MAX_PAGE).contains(value))
            .ok_or(ShopifyError::Input("limit must be from 1 to 50"))?,
    };
    let query = input
        .get("query")
        .map(|value| {
            value
                .as_str()
                .filter(|text| text.len() <= 500 && !text.chars().any(char::is_control))
                .map(str::to_owned)
                .ok_or(ShopifyError::Input("query must be at most 500 characters"))
        })
        .transpose()?;
    let after = input
        .get("after")
        .map(|value| {
            value
                .as_str()
                .filter(|cursor| {
                    !cursor.is_empty()
                        && cursor.len() <= 2048
                        && !cursor.chars().any(char::is_control)
                })
                .map(str::to_owned)
                .ok_or(ShopifyError::Input("after must be a valid Shopify cursor"))
        })
        .transpose()?;
    Ok(json!({"first":limit,"after":after,"query":query}))
}
