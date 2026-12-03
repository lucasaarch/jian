//! `POST /v1/webhook/{provider}`: the one webhook URL of each provider app.
//!
//! The order is the guarantee. The router refuses a body over
//! [`MAX_EVENT_BODY_BYTES`](jian_protocol::relay::link::MAX_EVENT_BODY_BYTES) with a 413 first;
//! then the provider must be one this relay serves; then the provider verifies the request.
//! Only a verified request is answered with anything but a 401, a challenge included, and only a
//! verified one reaches the outbox. The handler makes no call out of the relay: some providers
//! (Slack) want their answer within three seconds, so the work is one local transaction.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};

use crate::http::ApiError;
use crate::store::NewEvent;
use crate::{Challenge, RelayError, RelayState, Webhook, WebhookOutcome};

/// The header every delivery keeps: the gateway's plugin reads the body by it.
const CONTENT_TYPE: &str = "content-type";

/// Receives a provider's webhook. Answers 401 to one that does not verify, the provider's own
/// answer to a challenge, and 200 once what it means is written (or there was nothing to write).
pub(crate) async fn receive(
    State(relay): State<RelayState>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let relay = relay.inner();
    let (id, provider, ctx) = relay.provider(&provider)?;
    // A value that is not text cannot be a header a provider signs or names: it is left out.
    let received: Vec<(String, String)> = headers
        .iter()
        .filter_map(|(name, value)| {
            Some((name.as_str().to_owned(), value.to_str().ok()?.to_owned()))
        })
        .collect();
    let webhook = Webhook {
        headers: &received,
        body: &body,
    };
    let outcome = match provider.verify_webhook(&ctx, &webhook) {
        Ok(outcome) => outcome,
        Err(RelayError::WebhookRefused(why)) => {
            // The reason is the provider's own words about the request, never its secret.
            tracing::debug!(provider = %id, %why, "a webhook was refused");
            return Ok(StatusCode::UNAUTHORIZED.into_response());
        }
        Err(other) => return Err(other.into()),
    };
    match outcome {
        WebhookOutcome::Reply(challenge) => Ok(reply(challenge)),
        WebhookOutcome::Ignore => Ok(StatusCode::OK.into_response()),
        WebhookOutcome::Deliver(delivery) => {
            let kept = travelling(&received, provider.webhook_headers());
            let rows = relay
                .store
                .enqueue_event(NewEvent {
                    provider: &id,
                    external_ids: &delivery.external_ids,
                    headers: &kept,
                    body: &body,
                    now: ctx.now,
                })
                .await?;
            tracing::debug!(provider = %id, delivery = ?delivery.delivery_id, rows, "webhook queued");
            Ok(StatusCode::OK.into_response())
        }
        WebhookOutcome::Unbind {
            external_ids,
            reason,
        } => {
            let rows = relay
                .store
                .end_bindings(&id, &external_ids, reason, ctx.now)
                .await?;
            tracing::info!(provider = %id, ?reason, rows, "the provider ended bindings");
            Ok(StatusCode::OK.into_response())
        }
    }
}

/// The headers a delivery keeps, in the order received: `content-type` and those the provider
/// lists. A name that says signature never travels, whatever a provider lists: the relay checked
/// it, the gateway has no secret to check it with, and it would only be a replayable proof.
fn travelling(received: &[(String, String)], listed: &[&str]) -> Vec<(String, String)> {
    received
        .iter()
        .filter(|(name, _)| {
            (name == CONTENT_TYPE
                || listed
                    .iter()
                    .any(|listed| name.eq_ignore_ascii_case(listed)))
                && !name.contains("signature")
        })
        .cloned()
        .collect()
}

/// The provider's immediate answer. One it built wrong (a status or type that is not HTTP) is a
/// 500: the provider retries, and nothing was written.
fn reply(challenge: Challenge) -> Response {
    let Ok(status) = StatusCode::from_u16(challenge.status) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let Ok(content_type) = HeaderValue::try_from(challenge.content_type) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    (
        status,
        [(header::CONTENT_TYPE, content_type)],
        challenge.body,
    )
        .into_response()
}
