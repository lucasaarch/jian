//! Slack's Events API requests, as the relay takes them: verified with the app's signing secret
//! and the five-minute window of `X-Slack-Request-Timestamp` (the check the channel has always
//! made, `signature::verify_at`, measured against the relay's clock), then sent to whoever is
//! bound to the event's `team_id`.
//!
//! The URL verification Slack sends when the request URL is set is answered at once with its
//! challenge, and never stored. An uninstall, or a revoked bot token, ends the team's bindings
//! instead of passing the event on.

use jian_protocol::relay::link::UnboundReason;
use jian_relay::{Challenge, Delivery, ProviderCtx, RelayError, Secret, Webhook, WebhookOutcome};
use serde_json::{Value, json};

use super::{APP_ID, SIGNING_SECRET, failed};
use crate::oauth::valid_workspace_id;
use crate::signature::verify_at;

/// The longest URL verification challenge answered, in bytes: Slack's are a few dozen.
const CHALLENGE_MAX: usize = 512;

/// Verifies `webhook` and says what it means.
pub(super) fn outcome(
    ctx: &ProviderCtx<'_>,
    webhook: &Webhook<'_>,
) -> Result<WebhookOutcome, RelayError> {
    let secret = ctx
        .app
        .secrets
        .get(SIGNING_SECRET)
        .map(Secret::expose)
        .filter(|secret| !secret.is_empty())
        .ok_or_else(|| failed("the relay's Slack app has no signing secret"))?;
    let app_id = ctx.app.config[APP_ID]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| failed("the relay's Slack app has no app id"))?;
    let (Some(timestamp), Some(signature)) = (
        header(webhook, "x-slack-request-timestamp"),
        header(webhook, "x-slack-signature"),
    ) else {
        return Err(refused("the request is not signed"));
    };
    if !verify_at(secret, timestamp, signature, webhook.body, ctx.now) {
        return Err(refused(
            "the request's signature or timestamp does not match",
        ));
    }
    let payload: Value =
        serde_json::from_slice(webhook.body).map_err(|_| refused("the request is not JSON"))?;
    match payload["type"].as_str() {
        Some("url_verification") => challenge(&payload),
        Some("event_callback") => {
            // The signing secret is the app's, but an event for another app would be bound to
            // the wrong one: only this app's events are believed.
            if payload["api_app_id"].as_str() != Some(app_id) {
                return Err(refused("the event is for another app"));
            }
            Ok(event(&payload))
        }
        _ => Ok(WebhookOutcome::Ignore),
    }
}

/// The answer to Slack's URL verification: its challenge, back as JSON.
fn challenge(payload: &Value) -> Result<WebhookOutcome, RelayError> {
    let challenge = payload["challenge"]
        .as_str()
        .filter(|text| !text.is_empty() && text.len() <= CHALLENGE_MAX)
        .ok_or_else(|| refused("the URL verification has no usable challenge"))?;
    Ok(WebhookOutcome::Reply(Challenge {
        status: 200,
        content_type: "application/json".to_owned(),
        body: json!({ "challenge": challenge }).to_string().into_bytes(),
    }))
}

fn event(payload: &Value) -> WebhookOutcome {
    let Some(team) = payload["team_id"]
        .as_str()
        .filter(|team| valid_workspace_id(team, b"TE"))
    else {
        return WebhookOutcome::Ignore;
    };
    let external_ids = vec![team.to_owned()];
    let inner = &payload["event"];
    let reason = match inner["type"].as_str() {
        Some("app_uninstalled") => Some(UnboundReason::Removed),
        // Only the bot's token is what the binding stands for: a person's token revoked leaves
        // the app installed.
        Some("tokens_revoked")
            if inner["tokens"]["bot"]
                .as_array()
                .is_some_and(|bots| !bots.is_empty()) =>
        {
            Some(UnboundReason::Revoked)
        }
        _ => None,
    };
    if let Some(reason) = reason {
        return WebhookOutcome::Unbind {
            external_ids,
            reason,
        };
    }
    WebhookOutcome::Deliver(Delivery {
        external_ids,
        delivery_id: payload["event_id"].as_str().map(str::to_owned),
    })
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
