use std::fmt::Write as _;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_protocol::relay::ProviderId;
use jian_store::secrets::Secret;
use sha2::{Digest as _, Sha256};
use zeroize::Zeroizing;

use crate::{BindingId, KeyId, RelayError, RelayStore};

/// A key is `jrk_`, the key id's hex and 256 random bits. The id lets a lookup find one row
/// instead of comparing against every hash.
const KEY_PREFIX: &str = "jrk_";
const SECRET_BYTES: usize = 32;

/// What a key's tenant is bound to at a provider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Binding {
    /// The binding's id.
    pub id: BindingId,
    /// The key the binding belongs to.
    pub key: KeyId,
    /// The tenant of the key's gateway.
    pub tenant: String,
    /// The provider.
    pub provider: ProviderId,
    /// The provider's id for the bound thing.
    pub external_id: String,
    /// When it was bound, in Unix seconds.
    pub created_at: i64,
}

impl RelayStore {
    /// Issues a key for a gateway deployment. `origin` is the origin a connect's `return_to` must
    /// sit under. Returns the key's id and the key itself, which is shown once: only its SHA-256
    /// is stored.
    pub async fn issue_key(
        &self,
        label: &str,
        origin: &str,
    ) -> Result<(KeyId, Secret), RelayError> {
        let id = KeyId::generate()?;
        let mut bytes = Zeroizing::new([0_u8; SECRET_BYTES]);
        getrandom::fill(bytes.as_mut()).map_err(|_| RelayError::Random)?;
        let key = Secret::new(format!(
            "{KEY_PREFIX}{}.{}",
            id.as_str().trim_start_matches("rk_"),
            URL_SAFE_NO_PAD.encode(bytes.as_ref())
        ));
        sqlx::query("INSERT INTO relay.keys (id, label, origin, hash) VALUES ($1, $2, $3, $4)")
            .bind(id.as_str())
            .bind(label)
            .bind(origin)
            .bind(hash_hex(key.expose()))
            .execute(self.pool())
            .await
            .map_err(RelayError::query("issue a key"))?;
        Ok((id, key))
    }

    /// The id of the key `presented` is, when it is a key that exists and is not revoked.
    pub async fn verify_key(&self, presented: &str) -> Result<Option<KeyId>, RelayError> {
        let Some(id) = presented
            .strip_prefix(KEY_PREFIX)
            .and_then(|rest| rest.split_once('.'))
            .and_then(|(hex, _)| KeyId::parse(&format!("rk_{hex}")))
        else {
            return Ok(None);
        };
        let row: Option<(String, bool)> =
            sqlx::query_as("SELECT hash, revoked_at IS NOT NULL FROM relay.keys WHERE id = $1")
                .bind(id.as_str())
                .fetch_optional(self.pool())
                .await
                .map_err(RelayError::query("verify a key"))?;
        let Some((stored, revoked)) = row else {
            return Ok(None);
        };
        let same = constant_time_eq(stored.as_bytes(), hash_hex(presented).as_bytes());
        Ok((same && !revoked).then_some(id))
    }

    /// Revokes a key: it no longer verifies. Revoking twice, or a key that does not exist, is not
    /// an error; `false` says nothing changed.
    pub async fn revoke_key(&self, id: &KeyId) -> Result<bool, RelayError> {
        let changed = sqlx::query(
            "UPDATE relay.keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL",
        )
        .bind(id.as_str())
        .execute(self.pool())
        .await
        .map_err(RelayError::query("revoke a key"))?
        .rows_affected();
        Ok(changed > 0)
    }
}

fn hash_hex(text: &str) -> String {
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(text.as_bytes()) {
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

/// Compares without stopping at the first difference, so the time says nothing about how much of
/// a guess was right.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0_u8, |diff, (x, y)| diff | (x ^ y)) == 0
}
