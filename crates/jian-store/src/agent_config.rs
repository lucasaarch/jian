//! What an agent is set up with: the provider account and model it answers with,
//! and the machine its runs execute on.
//!
//! No row, or no model in it, means the workspace default (the first active account's first
//! model). Like the other calls a run makes, these take no caller: the routes check the agent is
//! the home's. No machine choice means the deploy's default (see `AgentMachine`).

use crate::{AgentId, Database, StoreError, TenantCtx};

/// The account and model an agent answers with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentModel {
    /// The provider account, by id.
    pub account: String,
    /// The provider's id of the model.
    pub model: String,
    /// How hard it thinks, by the level's name; `None` leaves it to the gateway.
    pub effort: Option<String>,
    /// Faster answers, at the vendor's higher price, from a model that offers them.
    pub fast: bool,
}

/// The account, the model, its level and whether it is fast.
type ModelRow = (Option<String>, Option<String>, Option<String>, bool);

impl Database {
    /// The model `agent` was given, if any.
    pub async fn agent_model(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
    ) -> Result<Option<AgentModel>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<ModelRow> = sqlx::query_as(
            "SELECT model_account, model, model_effort, model_fast FROM agent_config \
             WHERE agent_id = $1",
        )
        .bind(agent.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read an agent's model"))?;
        Ok(match row {
            Some((Some(account), Some(model), effort, fast)) => Some(AgentModel {
                account,
                model,
                effort,
                fast,
            }),
            _ => None,
        })
    }

    /// Gives `agent` a model, or takes it back with `None`. Whether the account exists is the
    /// caller's to check.
    pub async fn set_agent_model(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        model: Option<&AgentModel>,
    ) -> Result<(), StoreError> {
        const ACTION: &str = "set an agent's model";
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "INSERT INTO agent_config \
               (agent_id, model_account, model, model_effort, model_fast) \
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (agent_id) DO UPDATE \
             SET model_account = $2, model = $3, model_effort = $4, model_fast = $5, \
                 updated_at = now()",
        )
        .bind(agent.as_str())
        .bind(model.map(|m| m.account.as_str()))
        .bind(model.map(|m| m.model.as_str()))
        .bind(model.and_then(|m| m.effort.as_deref()))
        .bind(model.is_some_and(|m| m.fast))
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))
    }
}
