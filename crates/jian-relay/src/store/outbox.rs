//! The outbox: what a verified webhook leaves for the gateways bound to it.
//!
//! Each write is one transaction that also sends `NOTIFY relay_outbox`, which Postgres delivers
//! only once the rows are committed: a listener woken by it always finds them, and a failed write
//! leaves no row and wakes no one.

use jian_protocol::relay::ProviderId;
use jian_protocol::relay::link::UnboundReason;

use crate::{RelayError, RelayStore};

/// The channel a write notifies, so the link's sockets look for new rows without polling.
pub(crate) const OUTBOX_CHANNEL: &str = "relay_outbox";

/// A verified webhook to deliver.
pub(crate) struct NewEvent<'a> {
    pub provider: &'a ProviderId,
    /// The external ids it is about.
    pub external_ids: &'a [String],
    /// The headers that travel on, already filtered.
    pub headers: &'a [(String, String)],
    pub body: &'a [u8],
    /// Now, in Unix seconds, by the relay's clock.
    pub now: i64,
}

// Each row's relay event id is made by Postgres, `re_` and 32 hex digits (the shape of the
// relay's other ids), so one statement writes every copy at once.

/// One event row per distinct (key, tenant) bound to any of the external ids, its key live and
/// its binding not suspended.
const ENQUEUE_EVENT: &str = "INSERT INTO relay.outbox \
     (id, key_id, tenant, provider, kind, headers, body, created_at) \
     SELECT 're_' || replace(gen_random_uuid()::text, '-', ''), bound.key_id, bound.tenant, \
     $1, 'event', $2::jsonb, $3, to_timestamp($4::bigint) \
     FROM (SELECT DISTINCT b.key_id, b.tenant FROM relay.bindings b \
     JOIN relay.keys k ON k.id = b.key_id AND k.revoked_at IS NULL \
     WHERE b.provider = $1 AND b.external_id = ANY($5) AND b.suspended_at IS NULL) AS bound";

/// The bindings removed, and one unbound row for each whose key is live.
const REMOVE_BINDINGS: &str = "WITH changed AS ( \
     DELETE FROM relay.bindings WHERE provider = $1 AND external_id = ANY($2) \
     RETURNING key_id, tenant, external_id) \
     INSERT INTO relay.outbox \
     (id, key_id, tenant, provider, kind, external_id, reason, created_at) \
     SELECT 're_' || replace(gen_random_uuid()::text, '-', ''), changed.key_id, changed.tenant, \
     $1, 'unbound', changed.external_id, $3, to_timestamp($4::bigint) \
     FROM changed JOIN relay.keys k ON k.id = changed.key_id AND k.revoked_at IS NULL";

/// The bindings suspended (`$3` is `suspended`) or revived (`resumed`), and one unbound row for
/// each whose key is live.
const SUSPEND_BINDINGS: &str = "WITH changed AS ( \
     UPDATE relay.bindings \
     SET suspended_at = CASE WHEN $3 = 'suspended' THEN to_timestamp($4::bigint) END \
     WHERE provider = $1 AND external_id = ANY($2) \
     RETURNING key_id, tenant, external_id) \
     INSERT INTO relay.outbox \
     (id, key_id, tenant, provider, kind, external_id, reason, created_at) \
     SELECT 're_' || replace(gen_random_uuid()::text, '-', ''), changed.key_id, changed.tenant, \
     $1, 'unbound', changed.external_id, $3, to_timestamp($4::bigint) \
     FROM changed JOIN relay.keys k ON k.id = changed.key_id AND k.revoked_at IS NULL";

impl RelayStore {
    /// Writes one event row per tenant bound to any of the external ids, each with its own id, and
    /// answers how many. A tenant bound to two of them gets one copy. A binding that is suspended,
    /// or whose key was revoked, gets none.
    pub(crate) async fn enqueue_event(&self, event: NewEvent<'_>) -> Result<u64, RelayError> {
        const ACTION: &str = "queue a webhook";
        let headers = serde_json::Value::Array(
            event
                .headers
                .iter()
                .map(|(name, value)| serde_json::Value::from(vec![name.as_str(), value.as_str()]))
                .collect(),
        )
        .to_string();
        let mut tx = self
            .pool()
            .begin()
            .await
            .map_err(RelayError::query(ACTION))?;
        let written = sqlx::query(ENQUEUE_EVENT)
            .bind(event.provider.as_str())
            .bind(headers)
            .bind(event.body)
            .bind(event.now)
            .bind(event.external_ids)
            .execute(&mut *tx)
            .await
            .map_err(RelayError::query(ACTION))?
            .rows_affected();
        notify_and_commit(tx, written, ACTION).await?;
        Ok(written)
    }

    /// Applies what a provider says ended: the bindings of `external_ids` are removed, or for
    /// [`UnboundReason::Suspended`] marked suspended and for [`UnboundReason::Resumed`] revived.
    /// Each binding changed leaves one `unbound` row for its tenant, unless its key was revoked.
    /// Answers how many rows were written.
    pub(crate) async fn end_bindings(
        &self,
        provider: &ProviderId,
        external_ids: &[String],
        reason: UnboundReason,
        now: i64,
    ) -> Result<u64, RelayError> {
        const ACTION: &str = "end bindings";
        let statement = match reason {
            UnboundReason::Removed | UnboundReason::Revoked | UnboundReason::Unbound => {
                REMOVE_BINDINGS
            }
            UnboundReason::Suspended | UnboundReason::Resumed => SUSPEND_BINDINGS,
        };
        let mut tx = self
            .pool()
            .begin()
            .await
            .map_err(RelayError::query(ACTION))?;
        let written = sqlx::query(statement)
            .bind(provider.as_str())
            .bind(external_ids)
            .bind(reason_name(reason))
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(RelayError::query(ACTION))?
            .rows_affected();
        notify_and_commit(tx, written, ACTION).await?;
        Ok(written)
    }
}

/// Notifies the outbox's listeners when rows were written, then commits: both or neither.
async fn notify_and_commit(
    mut tx: sqlx::Transaction<'_, sqlx::Postgres>,
    written: u64,
    action: &'static str,
) -> Result<(), RelayError> {
    if written > 0 {
        sqlx::query("SELECT pg_notify($1, '')")
            .bind(OUTBOX_CHANNEL)
            .execute(&mut *tx)
            .await
            .map_err(RelayError::query(action))?;
    }
    tx.commit().await.map_err(RelayError::query(action))
}

/// The reason as the `Unbound` frame spells it.
fn reason_name(reason: UnboundReason) -> &'static str {
    match reason {
        UnboundReason::Removed => "removed",
        UnboundReason::Revoked => "revoked",
        UnboundReason::Unbound => "unbound",
        UnboundReason::Suspended => "suspended",
        UnboundReason::Resumed => "resumed",
    }
}
