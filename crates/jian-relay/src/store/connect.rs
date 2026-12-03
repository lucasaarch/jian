//! What the connect flow keeps: the one-time handles of a sign-in and the bindings it makes.

use jian_protocol::relay::ProviderId;
use jian_store::TokenHash;

use crate::{BindingId, KeyId, RelayError, RelayStore};

/// A handle's row, read back once by the exchange.
pub(crate) struct Pending {
    /// The tenant the sign-in was started for.
    pub tenant: String,
    /// The PKCE challenge the sign-in started with.
    pub challenge: String,
    /// The provider's redirect query, without the state.
    pub query: Vec<(String, String)>,
}

/// A handle to keep, with what it stands for.
pub(crate) struct NewHandle<'a> {
    pub hash: &'a TokenHash,
    pub key: &'a KeyId,
    pub tenant: &'a str,
    pub provider: &'a ProviderId,
    pub query: &'a [(String, String)],
    pub challenge: &'a str,
    /// When it stops working, in Unix seconds.
    pub expires_at: i64,
}

impl RelayStore {
    /// The origin a key's `return_to` must sit under, when the key exists and is not revoked.
    pub(crate) async fn key_origin(&self, key: &KeyId) -> Result<Option<String>, RelayError> {
        sqlx::query_scalar("SELECT origin FROM relay.keys WHERE id = $1 AND revoked_at IS NULL")
            .bind(key.as_str())
            .fetch_optional(self.pool())
            .await
            .map_err(RelayError::query("read a key's origin"))
    }

    /// Keeps a handle, and sweeps the ones that expired before `now` (Unix seconds) so the table
    /// holds no code for longer than a handle lives.
    pub(crate) async fn put_handle(
        &self,
        handle: NewHandle<'_>,
        now: i64,
    ) -> Result<(), RelayError> {
        const ACTION: &str = "keep a handle";
        let query = serde_json::Value::Array(
            handle
                .query
                .iter()
                .map(|(name, value)| serde_json::Value::from(vec![name.as_str(), value.as_str()]))
                .collect(),
        )
        .to_string();
        sqlx::query("DELETE FROM relay.handles WHERE expires_at <= to_timestamp($1::bigint)")
            .bind(now)
            .execute(self.pool())
            .await
            .map_err(RelayError::query(ACTION))?;
        sqlx::query(
            "INSERT INTO relay.handles \
             (hash, key_id, tenant, provider, query, challenge, expires_at) \
             VALUES ($1, $2, $3, $4, $5::jsonb, $6, to_timestamp($7::bigint))",
        )
        .bind(handle.hash.as_str())
        .bind(handle.key.as_str())
        .bind(handle.tenant)
        .bind(handle.provider.as_str())
        .bind(query)
        .bind(handle.challenge)
        .bind(handle.expires_at)
        .execute(self.pool())
        .await
        .map_err(RelayError::query(ACTION))?;
        Ok(())
    }

    /// Takes a handle of `key` for `provider`: the row is deleted whatever happens next, so a
    /// handle works once. `None` when there is no such handle, or it expired by `now`. A handle
    /// of another key is left alone, so a stranger cannot spend it.
    pub(crate) async fn take_handle(
        &self,
        hash: &TokenHash,
        key: &KeyId,
        provider: &ProviderId,
        now: i64,
    ) -> Result<Option<Pending>, RelayError> {
        let row: Option<(String, String, String, bool)> = sqlx::query_as(
            "DELETE FROM relay.handles WHERE hash = $1 AND key_id = $2 AND provider = $3 \
             RETURNING tenant, challenge, query::text, expires_at > to_timestamp($4::bigint)",
        )
        .bind(hash.as_str())
        .bind(key.as_str())
        .bind(provider.as_str())
        .bind(now)
        .fetch_optional(self.pool())
        .await
        .map_err(RelayError::query("take a handle"))?;
        let Some((tenant, challenge, query, live)) = row else {
            return Ok(None);
        };
        if !live {
            return Ok(None);
        }
        let query = serde_json::from_str(&query).map_err(|_| RelayError::Corrupt {
            what: "query",
            id: format!("handle of key {key}"),
        })?;
        Ok(Some(Pending {
            tenant,
            challenge,
            query,
        }))
    }

    /// Binds `external_id` to the key's tenant. Binding again what is bound already (a second
    /// sign-in to the same organization) changes nothing.
    pub(crate) async fn bind(
        &self,
        key: &KeyId,
        tenant: &str,
        provider: &ProviderId,
        external_id: &str,
    ) -> Result<(), RelayError> {
        sqlx::query(
            "INSERT INTO relay.bindings (id, key_id, tenant, provider, external_id) \
             VALUES ($1, $2, $3, $4, $5) \
             ON CONFLICT (key_id, tenant, provider, external_id) DO NOTHING",
        )
        .bind(BindingId::generate()?.as_str())
        .bind(key.as_str())
        .bind(tenant)
        .bind(provider.as_str())
        .bind(external_id)
        .execute(self.pool())
        .await
        .map_err(RelayError::query("bind an external id"))?;
        Ok(())
    }

    /// Whether `external_id` is bound to this key's tenant: the same external id bound to another
    /// tenant, or by another key, does not count.
    pub(crate) async fn is_bound(
        &self,
        key: &KeyId,
        tenant: &str,
        provider: &ProviderId,
        external_id: &str,
    ) -> Result<bool, RelayError> {
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM relay.bindings \
             WHERE key_id = $1 AND tenant = $2 AND provider = $3 AND external_id = $4)",
        )
        .bind(key.as_str())
        .bind(tenant)
        .bind(provider.as_str())
        .bind(external_id)
        .fetch_one(self.pool())
        .await
        .map_err(RelayError::query("check a binding"))
    }

    /// Removes the binding of `external_id` to this key's tenant only: the same external id bound
    /// to another tenant, or by another key, stays. `false` when there was none.
    pub(crate) async fn unbind(
        &self,
        key: &KeyId,
        tenant: &str,
        provider: &ProviderId,
        external_id: &str,
    ) -> Result<bool, RelayError> {
        let removed = sqlx::query(
            "DELETE FROM relay.bindings \
             WHERE key_id = $1 AND tenant = $2 AND provider = $3 AND external_id = $4",
        )
        .bind(key.as_str())
        .bind(tenant)
        .bind(provider.as_str())
        .bind(external_id)
        .execute(self.pool())
        .await
        .map_err(RelayError::query("unbind an external id"))?
        .rows_affected();
        Ok(removed > 0)
    }
}
