//! Sessions: the tokens the control plane asks for once a person has signed in there.
//!
//! A session is a row of `platform.api_tokens` of kind `session`: an opaque bearer that opens ONE
//! home as its owner, expires, and is kept as a hash only. It belongs to the home, not to anyone:
//! the gateway knows no people. Who may have one is the control plane's business; the store only
//! writes it, ends it, and checks on every request ([`Database::authenticate`]) that it is still
//! live.

use std::time::Duration;

use crate::secrets::Secret;
use crate::tokens::{OWNER_SUBJECT, TokenHash, TokenKind, generate_token};
use crate::{Database, StoreError, TenantCtx, TenantId};

/// A session just written: the token, shown once, and when it ends.
#[derive(Debug)]
pub struct NewSession {
    /// What the person presents from now on. The store keeps only its hash.
    pub token: Secret,
    /// When the session ends, UTC ISO 8601.
    pub expires_at: String,
}

impl Database {
    /// Starts a session of `ttl` that opens the home as its owner. The caller has already proved
    /// who the person is and that the home is theirs: the store asks nothing.
    pub async fn start_session(
        &self,
        ctx: &TenantCtx,
        ttl: Duration,
    ) -> Result<NewSession, StoreError> {
        const ACTION: &str = "start a session";
        let token = generate_token(TokenKind::Session)?;
        let hash = TokenHash::of(token.expose());
        let mut tx = self.platform_tx(ACTION).await?;
        let expires_at: String = sqlx::query_scalar(
            "INSERT INTO api_tokens (token_hash, tenant_id, kind, subject_id, expires_at) \
             VALUES ($1, $2, 'session', $3, now() + make_interval(secs => $4)) \
             RETURNING to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')",
        )
        .bind(hash.as_str())
        .bind(ctx.id().as_str())
        .bind(OWNER_SUBJECT)
        .bind(ttl.as_secs_f64())
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(NewSession { token, expires_at })
    }

    /// Ends every live session of the home, as when the control plane disables the person who
    /// owns it, and says how many it ended. The owner token, machines and phones keep working. A session's open
    /// sockets close at their next recheck, which is 30 s or less.
    pub async fn revoke_sessions(&self, tenant: &TenantId) -> Result<u64, StoreError> {
        const ACTION: &str = "end a home's sessions";
        let mut tx = self.platform_tx(ACTION).await?;
        let ended = sqlx::query(
            "UPDATE api_tokens SET revoked_at = now() \
             WHERE tenant_id = $1 AND kind = 'session' AND revoked_at IS NULL",
        )
        .bind(tenant.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(ended)
    }

    /// Ends one session. Only a session token is touched: the owner's, a machine's and a
    /// phone's are not ended by calling this with them.
    pub async fn end_session(&self, token: &TokenHash) -> Result<(), StoreError> {
        const ACTION: &str = "end a session";
        let mut tx = self.platform_tx(ACTION).await?;
        sqlx::query(
            "UPDATE api_tokens SET revoked_at = now() \
             WHERE token_hash = $1 AND kind = 'session' AND revoked_at IS NULL",
        )
        .bind(token.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }
}
