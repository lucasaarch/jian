//! A connect that has started and not finished: what a plugin keeps between sending the person to
//! a service and their coming back.
//!
//! Rows live in the tenant's own schema, so one tenant never sees another's reference, and they
//! are not held in memory, so any instance can finish what another started. A row is taken once
//! (read and deleted in one statement) and an expired one is as good as absent. The verifier is
//! sealed with the tenant's data key, bound to the tenant and the reference, and never logged.

use std::time::Duration;

use serde_json::Value;

use crate::secrets::{Secret, open_envelope, seal_envelope};
use crate::{Database, StoreError, TenantCtx};

/// How long a pending connect may wait for the person to come back.
pub const PENDING_CONNECT_TTL: Duration = Duration::from_mins(10);

/// A pending connect to keep.
#[derive(Debug)]
pub struct NewPendingConnect {
    /// The plugin that started it.
    pub plugin: String,
    /// The unguessable reference the gateway minted.
    pub account_ref: String,
    /// A PKCE verifier or similar; sealed at rest.
    pub verifier: Option<Secret>,
    /// Where the person returns to.
    pub return_to: String,
    /// What else the plugin needs to finish. Never a secret.
    pub data: Value,
    /// The agents the account will be for; `None` is every agent of the workspace.
    pub agents: Option<Vec<String>>,
}

/// A pending connect, as taken.
#[derive(Debug)]
pub struct PendingConnect {
    /// The plugin that started it.
    pub plugin: String,
    /// The reference it was kept under.
    pub account_ref: String,
    /// The verifier, opened.
    pub verifier: Option<Secret>,
    /// Where the person returns to.
    pub return_to: String,
    /// What else the plugin kept.
    pub data: Value,
    /// The agents the account will be for; `None` is every agent of the workspace.
    pub agents: Option<Vec<String>>,
}

/// `plugin, verifier, return_to, data, agents, not expired`.
type TakenRow = (
    String,
    Option<Vec<u8>>,
    String,
    Value,
    Option<Vec<String>>,
    bool,
);

/// What a pending connect's verifier is bound to.
fn verifier_owner(account_ref: &str) -> String {
    format!("pending_connect:{account_ref}")
}

impl Database {
    /// Keeps a pending connect for [`PENDING_CONNECT_TTL`], replacing one under the same
    /// reference, and sweeps the ones that have expired.
    pub async fn put_pending_connect(
        &self,
        ctx: &TenantCtx,
        pending: &NewPendingConnect,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "keep a pending connect";
        let sealed = match &pending.verifier {
            Some(secret) => {
                let dek = self.data_key(ctx.id()).await?;
                Some(seal_envelope(
                    dek.expose(),
                    ctx.id().as_str(),
                    &verifier_owner(&pending.account_ref),
                    secret.expose().as_bytes(),
                )?)
            }
            None => None,
        };
        let mut tx = self.begin(ctx).await?;
        sqlx::query("DELETE FROM pending_connects WHERE expires_at <= now()")
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        sqlx::query(
            "INSERT INTO pending_connects \
             (account_ref, plugin, verifier, return_to, data, agents, expires_at) \
             VALUES ($1, $2, $3, $4, $5, $7, now() + make_interval(secs => $6)) \
             ON CONFLICT (account_ref) DO UPDATE SET plugin = EXCLUDED.plugin, \
             verifier = EXCLUDED.verifier, return_to = EXCLUDED.return_to, \
             data = EXCLUDED.data, agents = EXCLUDED.agents, expires_at = EXCLUDED.expires_at",
        )
        .bind(&pending.account_ref)
        .bind(&pending.plugin)
        .bind(sealed)
        .bind(&pending.return_to)
        .bind(&pending.data)
        .bind(PENDING_CONNECT_TTL.as_secs_f64())
        .bind(&pending.agents)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// Takes the pending connect `plugin` kept under `account_ref`: deletes it and returns it.
    /// `None` when there is none, when it expired, when it was taken already, or when another
    /// plugin kept it (which leaves it where it is).
    pub async fn take_pending_connect(
        &self,
        ctx: &TenantCtx,
        plugin: &str,
        account_ref: &str,
    ) -> Result<Option<PendingConnect>, StoreError> {
        const ACTION: &str = "take a pending connect";
        let mut tx = self.begin(ctx).await?;
        let row: Option<TakenRow> = sqlx::query_as(
            "DELETE FROM pending_connects WHERE account_ref = $1 AND plugin = $2 \
             RETURNING plugin, verifier, return_to, data, agents, expires_at > now()",
        )
        .bind(account_ref)
        .bind(plugin)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        let Some((plugin, sealed, return_to, data, agents, live)) = row else {
            return Ok(None);
        };
        if !live {
            return Ok(None);
        }
        let verifier = match sealed {
            Some(envelope) => {
                let dek = self.data_key(ctx.id()).await?;
                let plain = open_envelope(
                    dek.expose(),
                    ctx.id().as_str(),
                    &verifier_owner(account_ref),
                    &envelope,
                )?;
                Some(Secret::new(String::from_utf8_lossy(&plain)))
            }
            None => None,
        };
        Ok(Some(PendingConnect {
            plugin,
            account_ref: account_ref.to_owned(),
            verifier,
            return_to,
            data,
            agents,
        }))
    }
}
