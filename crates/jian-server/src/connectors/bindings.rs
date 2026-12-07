//! An account's binding at the relay, both ways: what the relay says happened to one
//! ([`LinkKind::Unbound`](jian_protocol::relay::link::LinkKind::Unbound)) changes the accounts it
//! is about, and an account the owner removes is unbound at the relay.
//!
//! An account is about a binding when its plugin is the binding's provider and its settings name
//! the binding's external id as `externalId`: the same match a delivered event is routed by. The
//! secret of an account is never read or logged here; a removed account's goes with it.

use std::time::Duration;

use jian_protocol::relay::connect::UnbindBody;
use jian_protocol::relay::link::UnboundReason;
use jian_protocol::relay::{self, ProviderId};
use jian_store::{ConnectorAccount, ConnectorAccountState, StoreError, TenantCtx, TenantId};

use crate::AppState;
use crate::relay::RelayError;

/// How long removing an account waits for the relay to drop its binding. The account is gone
/// whatever the relay answers, so a slow relay must not hold the owner's screen for its full call
/// timeout.
const UNBIND_TIMEOUT: Duration = Duration::from_secs(5);

/// Applies what the relay says happened to the binding of `external_id` to `tenant` for
/// `provider`: `removed`, `revoked` and `unbound` delete the accounts it is about, `suspended`
/// makes them inert and `resumed` revives them. A tenant this database does not hold is not
/// ours, and the frame is dropped.
///
/// # Errors
///
/// [`StoreError`] when the tenant could not be opened or an account not changed. The relay does
/// not send the frame again: the next call about the binding says `not_bound` instead.
pub(crate) async fn apply_unbound(
    app: &AppState,
    provider: &ProviderId,
    tenant: &str,
    external_id: &str,
    reason: UnboundReason,
) -> Result<usize, StoreError> {
    let provider = provider.as_str();
    let Ok(tenant) = TenantId::parse(tenant) else {
        tracing::warn!(
            provider,
            ?reason,
            "a relay unbound names no tenant id; dropped"
        );
        return Ok(0);
    };
    let ctx = match app.db.tenant(tenant).await {
        Ok(ctx) => ctx,
        Err(StoreError::TenantNotFound(_)) => {
            tracing::info!(
                provider,
                ?reason,
                "a relay unbound for a tenant this gateway does not hold; dropped"
            );
            return Ok(0);
        }
        Err(error) => return Err(error),
    };
    let accounts = app
        .db
        .connector_accounts_by_external_id(&ctx, provider, external_id)
        .await?;
    for account in &accounts {
        match reason {
            UnboundReason::Removed | UnboundReason::Revoked | UnboundReason::Unbound => {
                // The binding is already gone at the relay: nothing to unbind back.
                app.db.delete_connector_account(&ctx, &account.id).await?;
            }
            UnboundReason::Suspended => {
                app.db
                    .set_connector_account_state(
                        &ctx,
                        &account.id,
                        ConnectorAccountState::Suspended,
                    )
                    .await?;
            }
            UnboundReason::Resumed => {
                app.db
                    .set_connector_account_state(&ctx, &account.id, ConnectorAccountState::Active)
                    .await?;
            }
        }
    }
    tracing::info!(
        provider,
        ?reason,
        accounts = accounts.len(),
        "the relay says a binding changed"
    );
    Ok(accounts.len())
}

/// Tells the relay that `removed`, an account just deleted, no longer needs its binding, when it
/// had one: its plugin is a relay provider, it named an external id, and no other account of the
/// tenant still names the same one. Best effort: a relay that is not configured, down or refusing
/// is logged, and the account stays deleted. A binding left behind costs the relay a delivery the
/// gateway drops, never an account.
pub(crate) async fn unbind_removed(app: &AppState, ctx: &TenantCtx, removed: &ConnectorAccount) {
    let Ok(provider) = ProviderId::try_from(removed.plugin.as_str()) else {
        return;
    };
    let Some(external_id) = removed.config["externalId"].as_str() else {
        return;
    };
    match app
        .db
        .connector_accounts_by_external_id(ctx, provider.as_str(), external_id)
        .await
    {
        Ok(others) if others.is_empty() => {}
        // Another account of the tenant still uses the binding.
        Ok(_) => return,
        Err(error) => {
            tracing::warn!(%error, provider = provider.as_str(), "could not check a binding's other accounts; it is not unbound");
            return;
        }
    }
    let body = UnbindBody {
        tenant: ctx.id().as_str().to_owned(),
        external_id: external_id.to_owned(),
    };
    let path = relay::connect_unbind_path(&provider);
    let call = app
        .plugins
        .relay()
        .call::<_, serde_json::Value>(&path, &body);
    match tokio::time::timeout(UNBIND_TIMEOUT, call).await {
        Ok(Ok(_)) => {}
        Ok(Err(RelayError::NotConfigured)) => {
            tracing::debug!(
                provider = provider.as_str(),
                "no relay to unbind a removed account at"
            );
        }
        Ok(Err(error)) => {
            tracing::warn!(%error, provider = provider.as_str(), "the relay did not unbind a removed account; its binding stays");
        }
        Err(_) => {
            tracing::warn!(
                provider = provider.as_str(),
                "the relay did not answer the unbind of a removed account in time"
            );
        }
    }
}
