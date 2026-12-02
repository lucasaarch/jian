//! How a change reaches the sockets. The home's owner sees all of it, so a thread's events go to
//! the tenant's one feed of threads.

use jian_protocol::client::{DeltaPayload, Topic};
use jian_store::{TenantCtx, ThreadId};

use crate::AppState;
use crate::events::bus::EventBus;
use crate::threads::views::thread_view;

/// Sends `payload` to whoever follows the home's threads.
pub(crate) async fn announce(app: &AppState, ctx: &TenantCtx, payload: DeltaPayload) {
    announce_with(app.events.as_ref(), ctx, payload).await;
}

/// [`announce`] for what holds a bus but no [`AppState`], as a job does.
pub(crate) async fn announce_with(events: &dyn EventBus, ctx: &TenantCtx, payload: DeltaPayload) {
    events.publish(ctx.id(), Topic::Threads, payload).await;
}

/// A thread as it is now, for a `thread.updated` after a change.
pub(crate) async fn announce_thread(app: &AppState, ctx: &TenantCtx, thread: &ThreadId) {
    match app.db.thread(ctx, thread).await {
        Ok(Some(found)) => {
            let payload = DeltaPayload::ThreadUpdated(thread_view(&found));
            announce(app, ctx, payload).await;
        }
        Ok(None) => {}
        Err(error) => tracing::warn!(%error, "could not read a thread to announce it"),
    }
}
