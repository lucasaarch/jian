//! What the gateway does with an event the relay delivers: it queues the work in the tenant the
//! event names, and only then may the event be acked.
//!
//! The relay delivers at least once, and an event it does not hear an ack for comes back after 60
//! seconds. So [`take`] answers whether to ack: yes once the work is queued, and yes for an event
//! that can never be queued here (a tenant this database does not hold, a provider this build does
//! not carry, a body the channel refuses), which would only come back for 24 hours; no when the
//! store failed, so the relay sends it again. A repeat queues nothing new: the plugin's jobs are
//! keyed by the provider's delivery id, the channel's by the delivery's dedup key.

use jian_channel_api::{WebhookOutcome, WebhookRequest};
use jian_protocol::relay::link::RelayEvent;
use jian_store::{StoreError, TenantId};

use crate::AppState;
use crate::connectors::plugin_webhook::{DeliverError, Delivery, deliver};

/// Queues `event`'s work and answers whether to ack it.
pub(super) async fn take(app: &AppState, event: RelayEvent) -> bool {
    let RelayEvent {
        id,
        provider,
        tenant,
        headers,
        body,
    } = event;
    let provider = provider.as_str();
    let Ok(tenant) = TenantId::parse(&tenant) else {
        tracing::warn!(event = %id, provider, "a relay event names no tenant id; dropped");
        return true;
    };
    let ctx = match app.db.tenant(tenant).await {
        Ok(ctx) => ctx,
        Err(StoreError::TenantNotFound(_)) => {
            tracing::warn!(event = %id, provider, "a relay event for a tenant this gateway does not hold; dropped");
            return true;
        }
        Err(error) => {
            tracing::warn!(%error, event = %id, provider, "cannot open the tenant of a relay event; the relay sends it again");
            return false;
        }
    };
    if app.plugins.plugin(provider).is_some() {
        let delivery = Delivery {
            plugin: provider.to_owned(),
            headers,
            body,
        };
        return match deliver(&app.plugins, &app.db, ctx.id(), delivery).await {
            Ok(_) => true,
            Err(DeliverError::Store(error)) => {
                tracing::warn!(%error, event = %id, provider, "cannot queue a relay event; the relay sends it again");
                false
            }
            Err(error) => {
                tracing::warn!(%error, event = %id, provider, "a relay event was dropped");
                true
            }
        };
    }
    let Some(channel) = app.channels.provider(provider) else {
        tracing::warn!(event = %id, provider, "a relay event for a provider this build does not carry; dropped");
        return true;
    };
    let Some(webhook) = channel.webhook() else {
        tracing::warn!(event = %id, provider, "a relay event for a channel without webhooks; dropped");
        return true;
    };
    // Only the headers the channel declared reach it, as on its own webhook route.
    let wanted = &channel.spec().ingress.webhook_headers;
    let request = WebhookRequest {
        headers: headers
            .into_iter()
            .map(|(name, value)| (name.to_ascii_lowercase(), value))
            .filter(|(name, _)| wanted.contains(name))
            .collect(),
        body,
    };
    let delivery = match webhook.receive(&request) {
        Ok(WebhookOutcome::Deliver(delivery)) => delivery,
        // A challenge or an event the channel does not act on: nothing to queue.
        Ok(WebhookOutcome::Respond(_) | WebhookOutcome::Ignore) => return true,
        Err(error) => {
            tracing::warn!(%error, event = %id, provider, "the channel refused a relay event; dropped");
            return true;
        }
    };
    match crate::channels::webhook::queue(&app.db, &ctx, provider, &delivery).await {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(%error, event = %id, provider, "cannot queue a relay event; the relay sends it again");
            false
        }
    }
}
