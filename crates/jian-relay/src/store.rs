//! The relay's database: keys, bindings, connect handles and the outbox, in the `relay` schema.
//!
//! The relay has its own database, its own migrations and its own control table
//! (`relay._sqlx_migrations`). The schema is created with no grants, so PUBLIC, and with it every
//! role of a gateway sharing the server, has no privilege on it.

mod connect;
mod keys;
mod outbox;

use jian_store::DatabaseUrl;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

use jian_protocol::relay::ProviderId;

use crate::{BindingId, KeyId, RelayError};

pub(crate) use connect::NewHandle;
pub use keys::Binding;
pub(crate) use keys::{KEY_REVOKED_CHANNEL, constant_time_eq};
pub(crate) use outbox::{NewEvent, OUTBOX_CHANNEL};

/// The key of the transaction-scoped advisory lock a migration takes (the bytes of `jianrely`).
const MIGRATION_LOCK: i64 = 0x6a69_616e_7265_6c79;

/// The relay's store.
#[derive(Clone)]
pub struct RelayStore {
    pool: PgPool,
}

impl RelayStore {
    /// Opens a pool of at most `max_connections` on the relay's database. It does not migrate:
    /// call [`migrate`](Self::migrate).
    pub async fn connect(url: &DatabaseUrl, max_connections: u32) -> Result<Self, RelayError> {
        let pool = PgPoolOptions::new()
            .max_connections(max_connections)
            .connect(url.expose())
            .await
            .map_err(RelayError::Connect)?;
        Ok(Self { pool })
    }

    /// A store on a pool that is already open.
    pub fn from_pool(pool: PgPool) -> Self {
        Self { pool }
    }

    /// Brings the `relay` schema to the latest migration, taking a lock so two relays that start
    /// together take turns. Forward only: an applied migration that was edited is an error.
    pub async fn migrate(&self) -> Result<(), RelayError> {
        const ACTION: &str = "migrate the relay schema";
        let mut migrator = sqlx::migrate!("./migrations");
        // sqlx's own lock is a session lock that a failed transaction would leave on a pooled
        // connection; the transaction-scoped one below ends with the transaction.
        migrator.set_locking(false);
        let mut tx = self.pool.begin().await.map_err(RelayError::query(ACTION))?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(MIGRATION_LOCK)
            .execute(&mut *tx)
            .await
            .map_err(RelayError::query(ACTION))?;
        // The control table is created on the search path, so it must be `relay` before sqlx
        // looks for it.
        sqlx::raw_sql(
            "CREATE SCHEMA IF NOT EXISTS relay; \
             REVOKE ALL ON SCHEMA relay FROM PUBLIC; \
             SET LOCAL search_path TO relay",
        )
        .execute(&mut *tx)
        .await
        .map_err(RelayError::query(ACTION))?;
        migrator
            .run_direct(None, &mut *tx, false)
            .await
            .map_err(RelayError::Migration)?;
        tx.commit().await.map_err(RelayError::query(ACTION))
    }

    /// Whether the database answers a trivial query: the binary's health check. It waits as long
    /// as the pool does for a connection, so a caller that must answer fast bounds it.
    pub async fn is_up(&self) -> bool {
        sqlx::query("SELECT 1").execute(&self.pool).await.is_ok()
    }

    /// Closes the pool, waiting for its connections to end.
    pub async fn close(&self) {
        self.pool.close().await;
    }

    /// Removes a binding. A binding that does not exist is not an error: `false` says so.
    pub async fn revoke_binding(&self, id: &BindingId) -> Result<bool, RelayError> {
        let removed = sqlx::query("DELETE FROM relay.bindings WHERE id = $1")
            .bind(id.as_str())
            .execute(&self.pool)
            .await
            .map_err(RelayError::query("revoke a binding"))?
            .rows_affected();
        Ok(removed > 0)
    }

    /// The bindings of a key, oldest first.
    pub async fn list_bindings(&self, key: &KeyId) -> Result<Vec<Binding>, RelayError> {
        let rows: Vec<(String, String, String, String, i64)> = sqlx::query_as(
            "SELECT id, tenant, provider, external_id, \
             EXTRACT(EPOCH FROM created_at)::bigint \
             FROM relay.bindings WHERE key_id = $1 ORDER BY created_at, id",
        )
        .bind(key.as_str())
        .fetch_all(&self.pool)
        .await
        .map_err(RelayError::query("list bindings"))?;
        rows.into_iter()
            .map(|(id, tenant, provider, external_id, created_at)| {
                let corrupt = |what| RelayError::Corrupt {
                    what,
                    id: id.clone(),
                };
                Ok(Binding {
                    id: BindingId::parse(&id).ok_or_else(|| corrupt("binding id"))?,
                    key: key.clone(),
                    tenant,
                    provider: ProviderId::try_from(provider).map_err(|_| corrupt("provider"))?,
                    external_id,
                    created_at,
                })
            })
            .collect()
    }

    pub(crate) fn pool(&self) -> &PgPool {
        &self.pool
    }
}

impl std::fmt::Debug for RelayStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RelayStore")
    }
}
