//! Linear's deliveries, as the relay takes them. One is believed only if its `Linear-Signature`
//! (the hex HMAC-SHA256 of the raw body, keyed by the application's webhook secret) is right,
//! compared in constant time by `ring`, **and** its `webhookTimestamp` is within
//! [`TIMESTAMP_WINDOW_MS`] of the relay's clock. The timestamp is inside the signed body, so a
//! recorded delivery replayed later fails the window. Inside it, a replay is a repeat of the same
//! `Linear-Delivery`, which the gateway already drops as a duplicate.
//!
//! A delivery goes to whoever is bound to its `organizationId`. The application's grant revoked
//! (`OAuthApp` `revoked`) ends those bindings instead.

use jian_protocol::relay::link::UnboundReason;
use jian_relay::{Delivery, ProviderCtx, RelayError, Secret, Webhook, WebhookOutcome};
use ring::hmac;
use serde_json::Value;

use super::{WEBHOOK_SECRET, failed};
use crate::ids::id as plain_id;

/// How far a delivery's own clock may be from the relay's, in milliseconds. Linear's guidance is
/// one minute: wide enough for a skewed clock and a retry in flight, short enough that a recorded
/// delivery is of no use.
pub const TIMESTAMP_WINDOW_MS: i64 = 60_000;

/// What travels on beside `content-type`: the delivery id the gateway dedupes by and the event
/// kind.
pub(super) const HEADERS: &[&str] = &["linear-delivery", "linear-event"];

/// The `Linear-Signature` of `body` under `secret`: lowercase hex of its HMAC-SHA256. Linear
/// makes these; this is for a test that plays Linear.
#[must_use]
pub fn sign(secret: &str, body: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let tag = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()), body);
    let mut text = String::with_capacity(64);
    for byte in tag.as_ref() {
        text.push(char::from(HEX[usize::from(byte >> 4)]));
        text.push(char::from(HEX[usize::from(byte & 15)]));
    }
    text
}

/// Whether `signature` (hex) is the HMAC-SHA256 of `body` under `secret`. An empty secret never
/// verifies.
fn verify(secret: &str, body: &[u8], signature: &str) -> bool {
    if secret.is_empty() {
        return false;
    }
    let Some(expected) = unhex(signature.trim()) else {
        return false;
    };
    hmac::verify(
        &hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()),
        body,
        &expected,
    )
    .is_ok()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok())
        .collect()
}

/// Whether the delivery's `webhookTimestamp` (Unix milliseconds) is within the window of `now`
/// (Unix seconds). A body without one is not fresh.
fn fresh(payload: &Value, now: i64) -> bool {
    payload["webhookTimestamp"].as_i64().is_some_and(|at| {
        now.saturating_mul(1000).abs_diff(at) <= TIMESTAMP_WINDOW_MS.unsigned_abs()
    })
}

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
        .ok_or_else(|| failed("the relay's Linear app has no webhook secret"))?;
    let signature = header(webhook, "linear-signature")
        .ok_or_else(|| refused("the delivery has no Linear-Signature"))?;
    if !verify(secret, webhook.body, signature) {
        return Err(refused("the delivery's signature does not match"));
    }
    let payload: Value =
        serde_json::from_slice(webhook.body).map_err(|_| refused("the delivery is not JSON"))?;
    if !fresh(&payload, ctx.now) {
        return Err(refused("the delivery's timestamp is outside the window"));
    }
    let Some(organization) = payload["organizationId"].as_str().and_then(plain_id) else {
        return Ok(WebhookOutcome::Ignore);
    };
    let external_ids = vec![organization.to_owned()];
    if payload["type"].as_str() == Some("OAuthApp") && payload["action"].as_str() == Some("revoked")
    {
        return Ok(WebhookOutcome::Unbind {
            external_ids,
            reason: UnboundReason::Revoked,
        });
    }
    Ok(WebhookOutcome::Deliver(Delivery {
        external_ids,
        delivery_id: header(webhook, "linear-delivery").map(str::to_owned),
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
