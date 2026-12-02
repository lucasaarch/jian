//! Channel accounts: create, find, status and address.

use crate::agents::AgentId;
use crate::tokens::random_id;
use crate::{Database, StoreError, TenantCtx};
use sqlx::AssertSqlSafe;

use super::{COLUMNS, ChannelAccount, ChannelAccountId, ChannelStatus, Row, unique_or};

impl Database {
    /// Makes an account for an agent, which may hold one account on the channel. It starts as
    /// `needs_pairing`.
    pub async fn create_channel_account(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        provider: &str,
        owner_address: Option<&str>,
    ) -> Result<ChannelAccount, StoreError> {
        self.insert_channel_account(ctx, agent, provider, owner_address, false)
            .await
    }

    /// Makes an account on a channel that lets an agent hold several, each at its own address
    /// (see `channel_accounts_by_address`). It starts as `needs_pairing`.
    pub async fn create_multi_channel_account(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        provider: &str,
        owner_address: Option<&str>,
    ) -> Result<ChannelAccount, StoreError> {
        self.insert_channel_account(ctx, agent, provider, owner_address, true)
            .await
    }

    async fn insert_channel_account(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        provider: &str,
        owner_address: Option<&str>,
        multi_account: bool,
    ) -> Result<ChannelAccount, StoreError> {
        const ACTION: &str = "create a channel account";
        if !self.live_agent(ctx, agent).await? {
            return Err(StoreError::InvalidWorkspace("no such agent"));
        }
        let id = ChannelAccountId::new(random_id("cha_")?);
        let mut tx = self.begin(ctx).await?;
        let row: Row = sqlx::query_as(AssertSqlSafe(format!(
            "INSERT INTO channel_accounts (id, agent_id, provider, owner_address, multi_account) \
             VALUES ($1, $2, $3, $4, $5) RETURNING {COLUMNS}"
        )))
        .bind(id.as_str())
        .bind(agent.as_str())
        .bind(provider)
        .bind(owner_address)
        .bind(multi_account)
        .fetch_one(&mut *tx)
        .await
        .map_err(unique_or(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(row.account())
    }

    /// One channel account of the tenant.
    pub async fn channel_account(
        &self,
        ctx: &TenantCtx,
        id: &ChannelAccountId,
    ) -> Result<Option<ChannelAccount>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM channel_accounts WHERE id = $1"
        )))
        .bind(id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a channel account"))?;
        Ok(row.map(Row::account))
    }

    /// The accounts of one agent, oldest first.
    pub async fn channel_accounts_of(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
    ) -> Result<Vec<ChannelAccount>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM channel_accounts WHERE agent_id = $1 ORDER BY seq"
        )))
        .bind(agent.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read the channel accounts of an agent"))?;
        Ok(rows.into_iter().map(Row::account).collect())
    }

    /// The accounts of `provider` linked at `address`, within this tenant: what a delivery for
    /// that address fans out to.
    pub async fn channel_accounts_by_address(
        &self,
        ctx: &TenantCtx,
        provider: &str,
        address: &str,
    ) -> Result<Vec<ChannelAccount>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM channel_accounts \
             WHERE provider = $1 AND provider_address = $2 ORDER BY seq"
        )))
        .bind(provider)
        .bind(address)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("find channel accounts at an address"))?;
        Ok(rows.into_iter().map(Row::account).collect())
    }

    /// The accounts a gateway that serves this tenant must keep connected: the ones that were
    /// linked and not disconnected on purpose, and the ones given a bot token that no connection
    /// has used yet (made with a token, or imported with one). A new owner of the tenant's slot
    /// reads this to pick the connections up.
    pub async fn channel_accounts_to_connect(
        &self,
        ctx: &TenantCtx,
    ) -> Result<Vec<ChannelAccount>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM channel_accounts \
             WHERE (status = 'connected' AND provider_address IS NOT NULL) \
                OR (status = 'needs_pairing' AND EXISTS (SELECT 1 FROM channel_session s \
                    WHERE s.account_id = channel_accounts.id AND s.key = 'token')) \
             ORDER BY seq"
        )))
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read the channel accounts to connect"))?;
        Ok(rows.into_iter().map(Row::account).collect())
    }

    /// Records where the account stands.
    pub async fn set_channel_status(
        &self,
        ctx: &TenantCtx,
        id: &ChannelAccountId,
        status: ChannelStatus,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "set a channel account's status";
        let mut tx = self.begin(ctx).await?;
        sqlx::query("UPDATE channel_accounts SET status = $2, updated_at = now() WHERE id = $1")
            .bind(id.as_str())
            .bind(status.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }

    /// Records who the account is on the provider. The first one sticks: a different one answers
    /// `false` and changes nothing, because a reply queued for this number must never leave from
    /// another. Disconnecting (see [`Self::clear_channel_address`]) is how a new phone is allowed.
    pub async fn bind_channel_address(
        &self,
        ctx: &TenantCtx,
        id: &ChannelAccountId,
        address: &str,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "bind a channel account to its number";
        let mut tx = self.begin(ctx).await?;
        let bound: Option<String> = sqlx::query_scalar(
            "UPDATE channel_accounts SET provider_address = $2, updated_at = now() \
             WHERE id = $1 AND (provider_address IS NULL OR provider_address = $2) \
             RETURNING id",
        )
        .bind(id.as_str())
        .bind(address)
        .fetch_optional(&mut *tx)
        .await
        .map_err(unique_or(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(bound.is_some())
    }

    /// Lets the account be paired with another number. The caller discards the session's keys
    /// from the vault; they belong to the old number.
    pub async fn clear_channel_address(
        &self,
        ctx: &TenantCtx,
        id: &ChannelAccountId,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "forget a channel account's number";
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE channel_accounts SET provider_address = NULL, status = 'needs_pairing', \
             updated_at = now() WHERE id = $1",
        )
        .bind(id.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }
}
