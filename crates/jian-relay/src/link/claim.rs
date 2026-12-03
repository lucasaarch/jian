//! The outbox as the link reads it: take one row for a socket, ack it, sweep what is done.
//!
//! Every time is the relay's clock, passed in, so a test moves a manual one past the ack wait or
//! the retention instead of sleeping.

use jian_protocol::relay::ProviderId;
use jian_protocol::relay::link::{CONTROL_STREAM, LinkFrame, LinkKind, RelayEvent, UnboundReason};

use crate::{KeyId, RelayError, RelayStore};

/// How long a delivered event waits for its ack before any socket of its key may take it again,
/// in seconds.
pub(crate) const ACK_WAIT_SECONDS: i64 = 60;

/// How long a row is kept, delivered or not, in seconds: after that it is never delivered and
/// the next sweep deletes it.
pub(crate) const KEEP_SECONDS: i64 = 24 * 60 * 60;

/// Takes the key's oldest row that is not acked, younger than `$5` seconds, and either never
/// delivered or delivered at least `$4` seconds ago, for the claimer `$2` at `$3`.
///
/// `FOR UPDATE SKIP LOCKED` is what keeps one row on one socket: a row another claimer is taking
/// is skipped, and one it took has a fresh `claimed_at` that no longer matches. A revoked key's
/// rows are never taken. An unbound is not acked (the protocol says a missed one is learnt as
/// `NotBound` later), so taking it is also its ack.
const CLAIM: &str = "UPDATE relay.outbox o \
     SET claimed_at = to_timestamp($3::bigint), claimed_by = $2, \
     acked_at = CASE WHEN o.kind = 'unbound' THEN to_timestamp($3::bigint) END \
     WHERE o.id = (SELECT p.id FROM relay.outbox p \
     JOIN relay.keys k ON k.id = p.key_id AND k.revoked_at IS NULL \
     WHERE p.key_id = $1 AND p.acked_at IS NULL \
     AND p.created_at > to_timestamp($3::bigint - $5::bigint) \
     AND (p.claimed_at IS NULL OR p.claimed_at <= to_timestamp($3::bigint - $4::bigint)) \
     ORDER BY p.created_at, p.id LIMIT 1 FOR UPDATE OF p SKIP LOCKED) \
     RETURNING o.id, o.tenant, o.provider, o.kind, o.headers::text AS headers, o.body, \
     o.external_id, o.reason";

/// Acks an event of the key `$2` that was delivered. An id of another key, never delivered, or
/// already acked changes nothing.
const ACK: &str = "UPDATE relay.outbox SET acked_at = to_timestamp($3::bigint) \
     WHERE id = $1 AND key_id = $2 AND kind = 'event' \
     AND claimed_at IS NOT NULL AND acked_at IS NULL";

/// Deletes the rows that are done, those past the retention and a revoked key's, which nothing
/// can take any more.
const SWEEP: &str = "DELETE FROM relay.outbox \
     WHERE acked_at IS NOT NULL OR created_at <= to_timestamp($1::bigint - $2::bigint) \
     OR key_id IN (SELECT id FROM relay.keys WHERE revoked_at IS NOT NULL)";

/// A row as [`CLAIM`] returns it.
#[derive(sqlx::FromRow)]
struct Claimed {
    id: String,
    tenant: String,
    provider: String,
    kind: String,
    /// `[[name, value], ...]` as JSON text: the crate reads JSON with serde, not sqlx.
    headers: String,
    body: Vec<u8>,
    external_id: Option<String>,
    reason: Option<String>,
}

impl RelayStore {
    /// Takes the next row for a socket of `key` and answers it as the frame to send, or `None`
    /// when nothing is waiting. `claimer` names the socket, for whoever reads the table.
    pub(crate) async fn claim(
        &self,
        key: &KeyId,
        claimer: &str,
        now: i64,
    ) -> Result<Option<LinkFrame>, RelayError> {
        let row: Option<Claimed> = sqlx::query_as(CLAIM)
            .bind(key.as_str())
            .bind(claimer)
            .bind(now)
            .bind(ACK_WAIT_SECONDS)
            .bind(KEEP_SECONDS)
            .fetch_optional(self.pool())
            .await
            .map_err(RelayError::query("take an outbox row"))?;
        row.map(frame).transpose()
    }

    /// Acks the event `id` for `key`. `false` when nothing changed: the id is another key's,
    /// unknown, not delivered yet or already acked, which the caller is not told apart.
    pub(crate) async fn ack(&self, key: &KeyId, id: &str, now: i64) -> Result<bool, RelayError> {
        let changed = sqlx::query(ACK)
            .bind(id)
            .bind(key.as_str())
            .bind(now)
            .execute(self.pool())
            .await
            .map_err(RelayError::query("ack an event"))?
            .rows_affected();
        Ok(changed > 0)
    }

    /// Deletes the acked rows, the ones older than [`KEEP_SECONDS`] and a revoked key's, answering
    /// how many.
    pub(crate) async fn sweep_outbox(&self, now: i64) -> Result<u64, RelayError> {
        let removed = sqlx::query(SWEEP)
            .bind(now)
            .bind(KEEP_SECONDS)
            .execute(self.pool())
            .await
            .map_err(RelayError::query("sweep the outbox"))?
            .rows_affected();
        Ok(removed)
    }
}

/// The frame a taken row is: an `Event` or an `Unbound`, on the control stream.
fn frame(row: Claimed) -> Result<LinkFrame, RelayError> {
    let corrupt = |what| RelayError::Corrupt {
        what,
        id: row.id.clone(),
    };
    let provider = ProviderId::try_from(row.provider.as_str()).map_err(|_| corrupt("provider"))?;
    let kind = match row.kind.as_str() {
        "event" => LinkKind::Event(RelayEvent {
            headers: serde_json::from_str(&row.headers).map_err(|_| corrupt("headers"))?,
            id: row.id.clone(),
            provider,
            tenant: row.tenant,
            body: row.body,
        }),
        "unbound" => {
            let reason = row.reason.clone().ok_or_else(|| corrupt("reason"))?;
            LinkKind::Unbound {
                provider,
                tenant: row.tenant,
                external_id: row
                    .external_id
                    .clone()
                    .ok_or_else(|| corrupt("external id"))?,
                reason: serde_json::from_value::<UnboundReason>(reason.into())
                    .map_err(|_| corrupt("reason"))?,
            }
        }
        _ => return Err(corrupt("kind")),
    };
    Ok(LinkFrame {
        stream: CONTROL_STREAM,
        kind,
    })
}
