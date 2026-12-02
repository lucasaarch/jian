//! The model an agent answers with: `/v1/agents/{id}/model`.
//!
//! Whoever is signed in to the home reads it and changes it. The account must be one of the
//! tenant's. The model's name is not checked against the vendor
//! here (that would be a call out): a run whose agent names a model its account no longer lists
//! answers with the tenant default.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_llm::Effort;
use jian_protocol::agents::{AgentModelView, SetAgentModelRequest};
use jian_store::{AgentModel, ProviderAccount};

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::records::{failure, seen_agent};
use crate::http::{Refusal, refuse, require_owner, tenant_ctx};
use crate::llm::account_models::in_use;

/// The choice as it stands now: another account of the same vendor may be the active one since.
fn view(accounts: &[ProviderAccount], chosen: Option<AgentModel>) -> AgentModelView {
    let account_id = chosen
        .as_ref()
        .map(|m| in_use(accounts, &m.account).map_or_else(|| m.account.clone(), |a| a.id.clone()));
    AgentModelView {
        account_id,
        effort: chosen.as_ref().and_then(|m| m.effort.clone()),
        fast: chosen.as_ref().is_some_and(|m| m.fast),
        model: chosen.map(|m| m.model),
    }
}

/// `GET /v1/agents/{id}/model`.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<AgentModelView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    let model = app
        .db
        .agent_model(&ctx, &agent)
        .await
        .map_err(|e| failure(&e))?;
    let accounts = app
        .db
        .provider_accounts(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(view(&accounts, model)))
}

/// `PUT /v1/agents/{id}/model`.
pub(crate) async fn put(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<SetAgentModelRequest>,
) -> Result<Json<AgentModelView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    let bad = |why: &str| refuse(StatusCode::BAD_REQUEST, "invalid_input", why);
    let accounts = app
        .db
        .provider_accounts(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    let chosen = match (body.account_id, body.model) {
        (None, None) => None,
        (Some(account), Some(model)) if !model.trim().is_empty() => {
            if !accounts.iter().any(|a| a.id == account) {
                return Err(bad("that provider account is not in this workspace"));
            }
            if let Some(effort) = &body.effort
                && Effort::parse(effort).is_none()
            {
                return Err(bad("that is not a reasoning level"));
            }

            Some(AgentModel {
                account,
                model,
                effort: body.effort,
                fast: body.fast,
            })
        }
        _ => return Err(bad("give an account and a model, or neither")),
    };
    app.db
        .set_agent_model(&ctx, &agent, chosen.as_ref())
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(view(&accounts, chosen)))
}
