//! Naming the agent's creator on an account made without their address.
//!
//! Whoever connects a bot does not know their own id on it, so the account starts with no
//! `owner_address` and their first message would be a stranger's. The panel asks for a code; the
//! creator sends it back from the chat (`/start <code>`), and that sender becomes the owner. Like
//! an identity link's code it is sent back from the channel, but it needs no one to confirm it:
//! only the creator, signed in to the home, could have read it. It works once and expires, and
//! the store keeps only its hash.

use crate::tokens::{TokenHash, random_id};
use crate::{Database, StoreError, TenantCtx};

use super::{ChannelAccount, ChannelAccountId};

/// How long a code waits to be sent back, in minutes.
const OWNER_CODE_MINUTES: i32 = 15;

/// A code that names whoever sends it as the account's owner. Shown once, to the creator.
#[derive(Clone, PartialEq, Eq)]
pub struct OwnerCode {
    /// The code: 32 lowercase hex digits, which a Telegram start parameter can carry.
    pub code: String,
    /// When it stops working, in milliseconds since the epoch.
    pub expires_ms: i64,
}

impl std::fmt::Debug for OwnerCode {
    // Whoever reads it can become the creator on the channel.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("OwnerCode")
            .field("code", &"<redacted>")
            .field("expires_ms", &self.expires_ms)
            .finish()
    }
}

/// Whether `text` is shaped like an [`OwnerCode`], so a `/start` with anything else is left to
/// the agent.
#[must_use]
pub fn is_owner_code(text: &str) -> bool {
    text.len() == 32
        && text
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

impl Database {
    /// A new code for the account's owner, replacing one that was waiting.
    pub async fn issue_channel_owner_code(
        &self,
        ctx: &TenantCtx,
        account: &ChannelAccountId,
    ) -> Result<OwnerCode, StoreError> {
        const ACTION: &str = "make a channel owner code";
        let code = random_id("")?;
        let mut tx = self.begin(ctx).await?;
        let expires_ms: i64 = sqlx::query_scalar(
            "INSERT INTO channel_owner_codes (account_id, code_hash, expires_at) \
             VALUES ($1, $2, now() + make_interval(mins => $3)) \
             ON CONFLICT (account_id) DO UPDATE SET code_hash = excluded.code_hash, \
                 expires_at = excluded.expires_at, created_at = now() \
             RETURNING (extract(epoch FROM expires_at) * 1000)::bigint",
        )
        .bind(account.as_str())
        .bind(TokenHash::of(&code).as_str())
        .bind(OWNER_CODE_MINUTES)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(OwnerCode { code, expires_ms })
    }

    /// Makes `address` the account's owner when `code` is the one waiting for it and has not
    /// expired, and the creator has that identity from now on. The code is used up. `false`, and
    /// nothing changed, for a wrong, used or expired code.
    pub async fn claim_channel_owner(
        &self,
        ctx: &TenantCtx,
        account: &ChannelAccount,
        code: &str,
        address: &str,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "claim a channel account as its owner";
        let mut tx = self.begin(ctx).await?;
        let used: Option<String> = sqlx::query_scalar(
            "DELETE FROM channel_owner_codes \
             WHERE account_id = $1 AND code_hash = $2 AND expires_at > now() \
             RETURNING account_id",
        )
        .bind(account.id.as_str())
        .bind(TokenHash::of(code).as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if used.is_none() {
            return Ok(false);
        }
        sqlx::query(
            "UPDATE channel_accounts SET owner_address = $2, updated_at = now() WHERE id = $1",
        )
        .bind(account.id.as_str())
        .bind(address)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        // Records the owner's address as the creator's identity, so they can be told things
        // there before they write again.
        self.ensure_creator(ctx, &account.agent).await?;
        Ok(true)
    }
}
