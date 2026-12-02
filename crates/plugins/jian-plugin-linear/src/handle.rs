//! What a delivery does once the relay has verified it: [`handle`] tells the agents what happened,
//! with the issue it is about so the host can send it to the thread started from that issue.
//!
//! [`external_id`] and [`delivery_id`] are how the gateway finds the accounts a delivery is for
//! and counts a repeat once: they read the delivery and trust nothing in it.

use jian_plugin_api::{AccountContext, AgentEvent, ItemRef, ToolError, WebhookRequest};
use serde_json::Value;

use crate::webhook::{organization_of, translate};

/// The longest delivery id taken: Linear's are UUIDs.
const MAX_DELIVERY_CHARS: usize = 64;

fn header<'r>(request: &'r WebhookRequest, name: &str) -> Option<&'r str> {
    request
        .headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

/// The workspace a delivery says it is for, as the account's `externalId` reads.
pub(crate) fn external_id(request: &WebhookRequest) -> Option<String> {
    let payload: Value = serde_json::from_slice(&request.body).ok()?;
    organization_of(&payload).map(str::to_owned)
}

/// `Linear-Delivery`, when it is an id: letters, digits and `-`, up to [`MAX_DELIVERY_CHARS`].
pub(crate) fn delivery_id(request: &WebhookRequest) -> Option<String> {
    header(request, "linear-delivery")
        .filter(|id| {
            !id.is_empty()
                && id.len() <= MAX_DELIVERY_CHARS
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        .map(str::to_owned)
}

/// Tells the agents of the account what the delivery means. Nothing for what means nothing to
/// them (another kind of event, an update that assigned nobody, what an app did).
pub(crate) async fn handle<'a>(
    ctx: &'a AccountContext<'a>,
    request: &'a WebhookRequest,
) -> Result<(), ToolError> {
    let Ok(payload) = serde_json::from_slice::<Value>(&request.body) else {
        return Ok(());
    };
    let Some(notice) = translate(&payload) else {
        return Ok(());
    };
    ctx.emit(AgentEvent {
        kind: notice.kind.to_owned(),
        item: notice.payload["issueId"].as_str().map(|id| ItemRef {
            kind: crate::ISSUE.to_owned(),
            id: id.to_owned(),
        }),
        key: delivery_id(request).map(|id| format!("linear:{id}")),
        payload: notice.payload,
        agent: None,
    })
    .await?;
    Ok(())
}
