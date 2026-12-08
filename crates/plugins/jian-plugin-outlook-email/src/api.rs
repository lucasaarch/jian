use jian_plugin_api::{AccountContext, HttpRequest, HttpResponse};
use serde_json::{Value, json};

use crate::error::OutlookError;

/// Microsoft Graph v1.0 base address.
pub(crate) const GRAPH: &str = "https://graph.microsoft.com/v1.0";

/// Sends a bounded Graph request with the account's bearer token.
pub(crate) async fn request(
    ctx: &AccountContext<'_>,
    token: &str,
    method: &str,
    url: String,
    body: Option<Value>,
    consistency: bool,
) -> Result<(u16, Value), OutlookError> {
    let mut headers = vec![("authorization".to_owned(), format!("Bearer {token}"))];
    if body.is_some() {
        headers.push(("content-type".to_owned(), "application/json".to_owned()));
    }
    if consistency {
        headers.push(("consistencylevel".to_owned(), "eventual".to_owned()));
    }
    let body = body
        .map(|value| serde_json::to_vec(&value))
        .transpose()
        .map_err(|_| OutlookError::Input("The request could not be encoded.".to_owned()))?;
    let response = ctx
        .http(HttpRequest {
            method: method.to_owned(),
            url,
            headers,
            body,
        })
        .await?;
    decode(&response)
}

fn decode(response: &HttpResponse) -> Result<(u16, Value), OutlookError> {
    let status = response.status;
    let value = if response.body.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&response.body).map_err(|_| {
            OutlookError::Api("Microsoft Graph returned unreadable JSON.".to_owned())
        })?
    };
    if status >= 400 {
        let code = value["error"]["code"].as_str().unwrap_or("request_failed");
        let message = value["error"]["message"]
            .as_str()
            .unwrap_or("Microsoft Graph refused the request.");
        return Err(OutlookError::Api(format!(
            "Microsoft Graph ({code}): {message}"
        )));
    }
    Ok((status, value))
}

/// Confirms the token can read the connected mailbox.
pub(crate) async fn verify(ctx: &AccountContext<'_>, token: &str) -> Result<(), OutlookError> {
    let (_, _) = request(
        ctx,
        token,
        "GET",
        format!("{GRAPH}/me?$select=id"),
        None,
        false,
    )
    .await?;
    Ok(())
}

/// Makes the JSON returned by sendMail's successful 202 response explicit.
pub(crate) fn accepted() -> Value {
    json!({"accepted": true, "note": "Microsoft Graph accepted the message for processing; delivery is not confirmed."})
}
