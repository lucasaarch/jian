//! Changing what a member may do, or whether they may come in, without ever leaving the tenant
//! without an active admin.

use crate::members::{Member, Role, member_in};
use crate::sessions::revoke_sessions;
use crate::tokens::AccountId;
use crate::{Database, StoreError, TenantCtx};

/// Refuses with [`StoreError::LastAdmin`] when `account` is the tenant's only active admin.
/// The admin rows are locked until the transaction ends, so two changes at once cannot both see
/// another admin left: the second waits, then counts again.
async fn keep_an_admin(
    tx: &mut sqlx::PgConnection,
    tenant: &str,
    account: &AccountId,
) -> Result<(), StoreError> {
    // In `seq` order, so two callers lock the same rows in the same order.
    let admins: Vec<String> = sqlx::query_scalar(
        "SELECT m.account_id FROM members m JOIN accounts a ON a.id = m.account_id \
         WHERE m.tenant_id = $1 AND m.role = 'admin' AND m.disabled_at IS NULL \
         AND a.disabled_at IS NULL ORDER BY m.seq FOR UPDATE OF m",
    )
    .bind(tenant)
    .fetch_all(&mut *tx)
    .await
    .map_err(StoreError::query("count the admins"))?;
    if admins.len() == 1 && admins[0] == account.as_str() {
        return Err(StoreError::LastAdmin);
    }
    Ok(())
}

impl Database {
    /// Gives the member this role in the tenant. `None` when the tenant has no such member.
    /// [`StoreError::LastAdmin`] when it would demote the tenant's only active admin.
    pub async fn set_member_role(
        &self,
        ctx: &TenantCtx,
        account: &AccountId,
        role: Role,
    ) -> Result<Option<Member>, StoreError> {
        const ACTION: &str = "change a member's role";
        let mut tx = self.platform_tx(ACTION).await?;
        if role != Role::Admin {
            keep_an_admin(&mut tx, ctx.id().as_str(), account).await?;
        }
        let found =
            sqlx::query("UPDATE members SET role = $3 WHERE tenant_id = $1 AND account_id = $2")
                .bind(ctx.id().as_str())
                .bind(account.as_str())
                .bind(role.as_str())
                .execute(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?
                .rows_affected();
        if found == 0 {
            return Ok(None);
        }
        let member = member_in(&mut tx, ctx.id().as_str(), account).await?;
        // A demoted admin stops hearing the chats they managed as one: an audience change.
        self.commit_audience(Some(ctx.id()), ACTION, tx.commit())
            .await?;
        Ok(member)
    }

    /// Stops the member opening this tenant and ends their sessions in it, in one transaction,
    /// so there is no moment when they are disabled and still let in. Their sessions in other
    /// tenants, and the account, are not touched. Disabling twice is not an error. `None` when
    /// the tenant has no such member. [`StoreError::LastAdmin`] when they are the tenant's only
    /// active admin.
    pub async fn disable_member(
        &self,
        ctx: &TenantCtx,
        account: &AccountId,
    ) -> Result<Option<Member>, StoreError> {
        const ACTION: &str = "disable a member";
        let mut tx = self.platform_tx(ACTION).await?;
        keep_an_admin(&mut tx, ctx.id().as_str(), account).await?;
        let found = sqlx::query(
            "UPDATE members SET disabled_at = COALESCE(disabled_at, now()) \
             WHERE tenant_id = $1 AND account_id = $2",
        )
        .bind(ctx.id().as_str())
        .bind(account.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        if found == 0 {
            return Ok(None);
        }
        revoke_sessions(&mut tx, account, Some(ctx.id().as_str()), None).await?;
        let member = member_in(&mut tx, ctx.id().as_str(), account).await?;
        self.commit_audience(Some(ctx.id()), ACTION, tx.commit())
            .await?;
        Ok(member)
    }
}
