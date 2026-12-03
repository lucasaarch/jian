//! The App's webhook deliveries, as the relay takes them: verified with the App's webhook secret
//! ([`crate::webhook::verify`], the check the plugin has always made), then sent to whoever is
//! bound to the delivery's `installation.id`.
//!
//! An installation that is deleted, suspended or unsuspended ends or changes its bindings: the
//! relay tells each bound tenant with an `Unbound` frame instead of passing the payload on.

use jian_protocol::relay::link::UnboundReason;
use jian_relay::{Delivery, ProviderCtx, RelayError, Secret, Webhook, WebhookOutcome};
use serde_json::Value;

use super::{WEBHOOK_SECRET, failed};
use crate::webhook::{installation_of, verify};

/// What travels on beside `content-type`: the event kind the plugin translates by, and the
/// delivery id it dedupes by.
pub(super) const HEADERS: &[&str] = &["x-github-event", "x-github-delivery"];

/// Verifies `webhook` and says what it means.
pub(super) fn outcome(
    ctx: &ProviderCtx<'_>,
    webhook: &Webhook<'_>,
) -> Result<WebhookOutcome, RelayError> {
    let secret = ctx
        .app
        .secrets
        .get(WEBHOOK_SECRET)
        .map(Secret::expose)
        .filter(|secret| !secret.is_empty())
        .ok_or_else(|| failed("the relay's GitHub App has no webhook secret"))?;
    let signature = header(webhook, "x-hub-signature-256")
        .ok_or_else(|| refused("the delivery has no X-Hub-Signature-256"))?;
    if !verify(secret, webhook.body, signature) {
        return Err(refused("the delivery's signature does not match"));
    }
    let payload: Value =
        serde_json::from_slice(webhook.body).map_err(|_| refused("the delivery is not JSON"))?;
    // An App's deliveries name their installation; one that does not (a ping of the App's own
    // webhook) is for no binding.
    let Some(installation) = installation_of(&payload) else {
        return Ok(WebhookOutcome::Ignore);
    };
    let external_ids = vec![installation.to_string()];
    if header(webhook, "x-github-event") == Some("installation") {
        let reason = match payload["action"].as_str() {
            Some("deleted") => Some(UnboundReason::Removed),
            Some("suspend") => Some(UnboundReason::Suspended),
            Some("unsuspend") => Some(UnboundReason::Resumed),
            _ => None,
        };
        if let Some(reason) = reason {
            return Ok(WebhookOutcome::Unbind {
                external_ids,
                reason,
            });
        }
    }
    Ok(WebhookOutcome::Deliver(Delivery {
        external_ids,
        delivery_id: header(webhook, "x-github-delivery").map(str::to_owned),
    }))
}

fn header<'a>(webhook: &Webhook<'a>, name: &str) -> Option<&'a str> {
    webhook
        .headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

fn refused(why: &str) -> RelayError {
    RelayError::WebhookRefused(why.to_owned())
}
