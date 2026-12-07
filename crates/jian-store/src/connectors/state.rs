//! What the relay says about an account's binding: finding the accounts a binding is about and
//! marking one suspended or active again.

use sqlx::AssertSqlSafe;

use crate::{Database, StoreError, TenantCtx};

use super::{COLUMNS, ConnectorAccount, ConnectorAccountId, ConnectorAccountState, Row, fill};

impl Database {
    /// The tenant's accounts of `plugin` whose settings name `external_id` as their `externalId`:
    /// the accounts a relay binding of that plugin's provider is about. Oldest first. Several when
    /// a person connected the same thing twice.
    pub async fn connector_accounts_by_external_id(
        &self,
        ctx: &TenantCtx,
        plugin: &str,
        external_id: &str,
    ) -> Result<Vec<ConnectorAccount>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM connector_accounts c \
             WHERE c.plugin = $1 AND c.config->>'externalId' = $2 ORDER BY c.seq"
        )))
        .bind(plugin)
        .bind(external_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read the accounts of a binding"))?;
        fill(&mut tx, rows).await
    }

    /// Marks an account suspended or active. `false` when the tenant has no such account. Setting
    /// the state it already has changes nothing, its `updated_at` included, so a repeated signal
    /// from the relay is harmless.
    pub async fn set_connector_account_state(
        &self,
        ctx: &TenantCtx,
        id: &ConnectorAccountId,
        state: ConnectorAccountState,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "change a connector account's state";
        let mut tx = self.begin(ctx).await?;
        let found: Option<(String,)> =
            sqlx::query_as("SELECT state FROM connector_accounts WHERE id = $1 FOR UPDATE")
                .bind(id.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        let Some((current,)) = found else {
            return Ok(false);
        };
        if current != state.as_str() {
            sqlx::query(
                "UPDATE connector_accounts SET state = $2, updated_at = now() WHERE id = $1",
            )
            .bind(id.as_str())
            .bind(state.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        }
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(true)
    }
}
