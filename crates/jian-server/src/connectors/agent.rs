//! The connector accounts of one agent: `/v1/agents/{id}/connectors*`.
//!
//! The shape of an agent's skills. The agent reaches the tenant's accounts and those made for
//! it; each can be switched off for this agent and limited to some of its tools, and nothing
//! else about a tenant account changes from here (its settings, its name and its sign-in are
//! changed in Settings, through `/v1/connector-accounts*`). What is chosen is stored by
//! [`jian_store::Database::set_agent_connector_enabled`] and applied when a run starts
//! ([`crate::connectors::plugin_tools::Plugins::tools`]), not by the screen.
//!
//! Whoever is signed in to the home lists and chooses. The list of what an account offers contacts
//! its service with the credentials the home gave it.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_plugin_api::shadows;
use jian_protocol::connectors::{
    AgentConnectorView, AgentConnectorsList, ConnectorToolView, ConnectorToolsList,
    SetAgentConnectorRequest, SetAgentConnectorToolsRequest,
};
use jian_store::{
    AgentId, ConnectorAccount, ConnectorAccountId, ConnectorChoice, ConnectorScope, TenantCtx,
};

use crate::AppState;
use crate::connectors::accounts::views;
use crate::connectors::plugin_tools::scoped;
use crate::http::auth::Principal;
use crate::http::shared::{failure, seen_agent};
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};

/// The agent's accounts, oldest first; with `service_tools`, only those whose plugin reads the
/// account's tools from its service.
async fn accounts_of(
    app: &AppState,
    ctx: &TenantCtx,
    agent: &AgentId,
    service_tools: bool,
) -> Result<Vec<AgentConnectorView>, Refusal> {
    let accounts: Vec<ConnectorAccount> = app
        .db
        .agent_connector_accounts(ctx, agent)
        .await
        .map_err(|e| failure(&e))?
        .into_iter()
        .filter(|account| !service_tools || app.plugins.serves_tools(&account.plugin))
        .collect();
    let choices = app
        .db
        .agent_connector_choices(ctx, agent)
        .await
        .map_err(|e| failure(&e))?;
    let choice_of = |account: &ConnectorAccount| -> Option<&ConnectorChoice> {
        choices.iter().find(|c| c.account == account.id)
    };
    // One that is switched off takes no place: the tenant's of the same name is the agent's.
    let own_on: Vec<&ConnectorAccount> = accounts
        .iter()
        .filter(|a| matches!(a.scope, ConnectorScope::Agents(_)))
        .filter(|a| choice_of(a).is_none_or(|c| c.enabled))
        .collect();
    let listed = views(app, ctx, &accounts).await?;
    Ok(accounts
        .iter()
        .zip(listed)
        .map(|(account, shown)| {
            let choice = choice_of(account);
            let replaced_by = (account.scope == ConnectorScope::Shared)
                .then(|| {
                    own_on
                        .iter()
                        .find(|own| shadows(&scoped(own).account, &scoped(account).account))
                        .map(|own| own.id.to_string())
                })
                .flatten();
            AgentConnectorView {
                account: shown,
                enabled: choice.is_none_or(|c| c.enabled),
                tools: choice.and_then(|c| c.tools.clone()),
                replaced_by,
            }
        })
        .collect())
}

/// One of the agent's accounts, as the choice is made: the agent must reach it. Anything else is
/// the same 404 as one that does not exist.
async fn reached(
    app: &AppState,
    ctx: &TenantCtx,
    agent: &AgentId,
    id: String,
) -> Result<ConnectorAccount, Refusal> {
    let id = ConnectorAccountId::new(id);
    app.db
        .agent_connector_accounts(ctx, agent)
        .await
        .map_err(|e| failure(&e))?
        .into_iter()
        .find(|account| account.id == id)
        .ok_or_else(|| not_found("connector account"))
}

async fn one(
    app: &AppState,
    ctx: &TenantCtx,
    agent: &AgentId,
    id: &ConnectorAccountId,
) -> Result<Json<AgentConnectorView>, Refusal> {
    accounts_of(app, ctx, agent, false)
        .await?
        .into_iter()
        .find(|s| s.account.id == id.as_str())
        .map(Json)
        .ok_or_else(|| not_found("connector account"))
}

/// What `GET /v1/agents/{id}/connectors` may be asked: `?tools=service` keeps the accounts whose
/// tools are read from their service.
#[derive(serde::Deserialize)]
pub(crate) struct ListQuery {
    tools: Option<String>,
}

/// `GET /v1/agents/{id}/connectors`.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<ListQuery>,
) -> Result<Json<AgentConnectorsList>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    Ok(Json(AgentConnectorsList {
        items: accounts_of(
            &app,
            &ctx,
            &agent,
            query.tools.as_deref() == Some("service"),
        )
        .await?,
    }))
}

/// `PUT /v1/agents/{id}/connectors/{account}`: offers the account to the agent, or stops.
pub(crate) async fn set(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, account)): Path<(String, String)>,
    Json(body): Json<SetAgentConnectorRequest>,
) -> Result<Json<AgentConnectorView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    let account = reached(&app, &ctx, &agent, account).await?;
    app.db
        .set_agent_connector_enabled(&ctx, &agent, &account.id, body.enabled)
        .await
        .map_err(|e| failure(&e))?;
    one(&app, &ctx, &agent, &account.id).await
}

/// `GET /v1/agents/{id}/connectors/{account}/tools`: what the account offers, for choosing. The
/// service is asked first, so a list not read yet is read; one that does not answer is a 400 with
/// the reason.
pub(crate) async fn tools(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, account)): Path<(String, String)>,
) -> Result<Json<ConnectorToolsList>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    let account = reached(&app, &ctx, &agent, account).await?;
    app.plugins
        .probe(&app.db, &ctx, &account)
        .await
        .map_err(|why| refuse(StatusCode::BAD_REQUEST, "account_unreachable", &why))?;
    Ok(Json(ConnectorToolsList {
        items: app
            .plugins
            .account_tools(&account)
            .into_iter()
            .map(|(name, description)| ConnectorToolView { name, description })
            .collect(),
    }))
}

/// `PUT /v1/agents/{id}/connectors/{account}/tools`: limits what the agent gets from the account
/// to the tools listed, or to every one with `null`.
pub(crate) async fn set_tools(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, account)): Path<(String, String)>,
    Json(body): Json<SetAgentConnectorToolsRequest>,
) -> Result<Json<AgentConnectorView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    let account = reached(&app, &ctx, &agent, account).await?;
    app.db
        .set_agent_connector_tools(&ctx, &agent, &account.id, body.tools.as_deref())
        .await
        .map_err(|e| failure(&e))?;
    one(&app, &ctx, &agent, &account.id).await
}
