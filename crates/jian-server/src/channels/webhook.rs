//! The webhook a provider calls for all of its accounts at once:
//! `POST /v1/public/channel-events/{kind}`.
//!
//! The provider has no token, so the channel verifies the request itself ([`ChannelWebhook`]);
//! only the headers it declared reach it. What it accepts is queued once per account linked at
//! the delivery's address, in every tenant that has one, so the slot owner of each tenant hands
//! it to that account's channel. A delivery nobody has an account for is acknowledged and
//! dropped. A delivery the relay forwards names its tenant, and is queued there only ([`queue`]).

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::future::BoxFuture;
use jian_channel_api::{
    ChannelError, MAX_WEBHOOK_BODY, WebhookDelivery, WebhookOutcome, WebhookRequest,
};
use jian_store::{ChannelAccountId, ChannelStatus, Database, NewJob, StoreError, TenantCtx};
use serde_json::{Value, json};

use crate::AppState;
use crate::http::{Refusal, internal, not_found, refuse};
use crate::{ChannelHub, JobContext, JobError, JobHandler};

/// A durable delivery queued for the tenant's slot owner.
pub const CHANNEL_WEBHOOK_KIND: &str = "channel.webhook";

/// The body limit of the route.
pub(crate) const MAX_BODY: usize = MAX_WEBHOOK_BODY;

/// `POST /v1/public/channel-events/{kind}`.
pub(crate) async fn receive(
    State(app): State<AppState>,
    Path(kind): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Refusal> {
    let Some(provider) = app.channels.provider(&kind) else {
        return Err(not_found("channel"));
    };
    let Some(webhook) = provider.webhook() else {
        return Err(not_found("channel"));
    };
    let request = WebhookRequest {
        headers: provider
            .spec()
            .ingress
            .webhook_headers
            .iter()
            .filter_map(|name| {
                let value = headers.get(name)?.to_str().ok()?;
                Some((name.clone(), value.to_owned()))
            })
            .collect(),
        body: body.to_vec(),
    };
    let outcome = webhook.receive(&request).map_err(|error| match error {
        ChannelError::Unauthorized => refuse(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "the request is not signed by the provider",
        ),
        ChannelError::NotConfigured => refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "not_configured",
            "this channel is not configured on this gateway",
        ),
        ChannelError::TooLarge => refuse(
            StatusCode::PAYLOAD_TOO_LARGE,
            "invalid_input",
            "the delivery is too large to queue safely",
        ),
        _ => refuse(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "the delivery is not one this channel takes",
        ),
    })?;
    let delivery = match outcome {
        WebhookOutcome::Respond(text) => {
            let value: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            return Ok(Json(value).into_response());
        }
        WebhookOutcome::Ignore => return Ok(StatusCode::NO_CONTENT.into_response()),
        WebhookOutcome::Deliver(delivery) => delivery,
    };
    for tenant in app.db.list_tenants().await.map_err(|e| internal(&e))? {
        let ctx = app.db.tenant(tenant).await.map_err(|e| internal(&e))?;
        queue(&app.db, &ctx, &kind, &delivery)
            .await
            .map_err(|e| internal(&e))?;
    }
    Ok(StatusCode::ACCEPTED.into_response())
}

/// Queues `delivery` once for each account of the `kind` channel linked at its address in the
/// tenant `ctx`, keyed `{kind}:{dedup}:{account}` so a repeat queues nothing new.
pub(crate) async fn queue(
    db: &Database,
    ctx: &TenantCtx,
    kind: &str,
    delivery: &WebhookDelivery,
) -> Result<(), StoreError> {
    let body = String::from_utf8_lossy(&delivery.body).into_owned();
    for account in db
        .channel_accounts_by_address(ctx, kind, &delivery.address)
        .await?
    {
        let job = NewJob::new(
            CHANNEL_WEBHOOK_KIND,
            json!({
                "accountId": account.id.as_str(),
                "address": delivery.address,
                "body": body,
            }),
        )
        .idempotent(format!("{kind}:{}:{}", delivery.dedup, account.id));
        db.enqueue_job(ctx, job).await?;
    }
    Ok(())
}

/// Hands queued deliveries to their account's channel on the slot owner.
#[derive(Clone)]
pub struct ChannelWebhookHandler {
    channels: ChannelHub,
}

impl ChannelWebhookHandler {
    /// A handler dispatching accepted deliveries to the channels of their accounts.
    #[must_use]
    pub fn new(channels: ChannelHub) -> Self {
        Self { channels }
    }

    async fn run(&self, context: JobContext) -> Result<(), JobError> {
        let JobContext { job, tenant, db } = context;
        let (Some(account), Some(address), Some(body)) = (
            job.payload["accountId"].as_str(),
            job.payload["address"].as_str(),
            job.payload["body"].as_str(),
        ) else {
            return Err(JobError::permanent("the channel webhook job is malformed"));
        };
        let account_id = ChannelAccountId::new(account);
        let Some(account) = db
            .channel_account(&tenant, &account_id)
            .await
            .map_err(|error| JobError::retry(error.to_string()))?
        else {
            return Ok(());
        };
        // The account may have been unlinked or moved since the delivery was queued.
        if account.provider_address.as_deref() != Some(address)
            || matches!(
                account.status,
                ChannelStatus::Disconnected | ChannelStatus::LoggedOut
            )
        {
            return Ok(());
        }
        match self
            .channels
            .push_verified(tenant.id(), &account_id, body.as_bytes())
            .await
        {
            Ok(()) => Ok(()),
            Err(ChannelError::NotConnected) => Err(JobError::retry(
                "the account's channel is not connected on its slot owner yet",
            )),
            Err(error) => Err(JobError::permanent(error.to_string())),
        }
    }
}

impl JobHandler for ChannelWebhookHandler {
    fn handle(&self, context: JobContext) -> BoxFuture<'_, Result<(), JobError>> {
        Box::pin(self.run(context))
    }
}
