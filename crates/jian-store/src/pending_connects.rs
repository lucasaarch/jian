//! A connect that has started and not finished: what a plugin keeps between sending the person to
//! a service and their coming back.
//!
//! Rows live in the tenant's own schema, so one tenant never sees another's reference, and they
//! are not held in memory, so any instance can finish what another started. A row is taken once
//! (read and deleted in one statement) and an expired one is as good as absent. The verifier is
//! sealed with the tenant's data key, bound to the tenant and the reference, and never logged.
//!
//! Once finished, the reference leaves an outcome for as long again: the account made, or why it
//! failed, so the screen that started the connect learns how the person's browser ended it.

use std::time::Duration;

use serde_json::Value;

use crate::secrets::{Secret, open_envelope, seal_envelope};
use crate::{ConnectorAccountId, Database, StoreError, TenantCtx};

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
    /// The agents the account will be for; `None` is every agent of the home.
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
    /// The agents the account will be for; `None` is every agent of the home.
    pub agents: Option<Vec<String>>,
}

/// The most characters of a failed connect's message that are kept.
const MAX_OUTCOME_MESSAGE_CHARS: usize = 1000;

/// Where a connect stands, as the screen that started it reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConnectStatus {
    /// Started; the person has not come back yet.
    Pending,
    /// Finished: the account it made, or signed in to again.
    Connected(ConnectorAccountId),
    /// Finished without an account: why, in words for the person. Never a secret.
    Failed(String),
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
        self.take_pending(ctx, Some(plugin), account_ref).await
    }

    /// Takes the pending connect kept under `account_ref`, whichever plugin kept it: for the
    /// browser coming back, which names the reference only. The same one-time rule as
    /// [`take_pending_connect`](Self::take_pending_connect).
    pub async fn take_pending_connect_by_ref(
        &self,
        ctx: &TenantCtx,
        account_ref: &str,
    ) -> Result<Option<PendingConnect>, StoreError> {
        self.take_pending(ctx, None, account_ref).await
    }

    async fn take_pending(
        &self,
        ctx: &TenantCtx,
        plugin: Option<&str>,
        account_ref: &str,
    ) -> Result<Option<PendingConnect>, StoreError> {
        const ACTION: &str = "take a pending connect";
        let mut tx = self.begin(ctx).await?;
        let row: Option<TakenRow> = sqlx::query_as(
            "DELETE FROM pending_connects WHERE account_ref = $1 \
             AND ($2::text IS NULL OR plugin = $2) \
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

    /// Keeps how the connect `plugin` started under `account_ref` ended, for
    /// [`PENDING_CONNECT_TTL`]: the account, or the message of its failure (cut to 1000
    /// characters). A second outcome for the same reference replaces the first.
    pub async fn put_connect_outcome(
        &self,
        ctx: &TenantCtx,
        plugin: &str,
        account_ref: &str,
        outcome: Result<&ConnectorAccountId, &str>,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "keep how a connect ended";
        let (account, message) = match outcome {
            Ok(id) => (Some(id.as_str().to_owned()), None),
            Err(why) => (
                None,
                Some(
                    why.chars()
                        .take(MAX_OUTCOME_MESSAGE_CHARS)
                        .collect::<String>(),
                ),
            ),
        };
        let mut tx = self.begin(ctx).await?;
        sqlx::query("DELETE FROM connect_outcomes WHERE expires_at <= now()")
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        sqlx::query(
            "INSERT INTO connect_outcomes (account_ref, plugin, account_id, message, expires_at) \
             VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5)) \
             ON CONFLICT (account_ref) DO UPDATE SET plugin = EXCLUDED.plugin, \
             account_id = EXCLUDED.account_id, message = EXCLUDED.message, \
             expires_at = EXCLUDED.expires_at",
        )
        .bind(account_ref)
        .bind(plugin)
        .bind(account)
        .bind(message)
        .bind(PENDING_CONNECT_TTL.as_secs_f64())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// Where the connect `plugin` started under `account_ref` stands. `None` when there is no
    /// such connect of that plugin in this tenant, or it expired (finished or not).
    pub async fn connect_status(
        &self,
        ctx: &TenantCtx,
        plugin: &str,
        account_ref: &str,
    ) -> Result<Option<ConnectStatus>, StoreError> {
        const ACTION: &str = "read where a connect stands";
        let mut tx = self.begin(ctx).await?;
        let ended: Option<(Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT account_id, message FROM connect_outcomes \
             WHERE account_ref = $1 AND plugin = $2 AND expires_at > now()",
        )
        .bind(account_ref)
        .bind(plugin)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let status = match ended {
            Some((Some(id), _)) => Some(ConnectStatus::Connected(ConnectorAccountId::new(id))),
            Some((None, message)) => Some(ConnectStatus::Failed(message.unwrap_or_default())),
            None => sqlx::query_scalar::<_, bool>(
                "SELECT true FROM pending_connects \
                 WHERE account_ref = $1 AND plugin = $2 AND expires_at > now()",
            )
            .bind(account_ref)
            .bind(plugin)
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?
            .map(|_| ConnectStatus::Pending),
        };
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(status)
    }
}
