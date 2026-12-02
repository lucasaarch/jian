//! The MCP servers of one agent: `/v1/agents/{id}/mcp-servers*`.
//!
//! The shape of an agent's skills. The agent reaches the workspace's servers and those made for
//! it; each can be switched off for this agent and limited to some of its tools, and nothing
//! else about a workspace server changes from here (its address, its name and its sign-in are
//! changed in Settings, through `/v1/connector-accounts*`). What is chosen is stored by
//! [`jian_store::Database::set_agent_connector_enabled`] and applied when a run starts
//! ([`crate::plugins::Plugins::tools`]), not by the screen.
//!
//! Who may see and who may choose is the agent's, as for its skills: a member who sees the agent
//! lists, one who manages it chooses. The list of what a server offers is for choosing, so it is
//! the managers' too: it contacts the server with the credentials the workspace gave it.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_plugin_api::shadows;
use jian_plugin_mcp::MCP_ID;
use jian_protocol::mcp::{
    AgentMcpServerView, AgentMcpServersList, McpToolView, McpToolsList, SetAgentMcpServerRequest,
    SetAgentMcpToolsRequest,
};
use jian_store::{
    AgentId, ConnectorAccount, ConnectorAccountId, ConnectorChoice, ConnectorScope, TenantCtx,
    Viewer,
};

use crate::AppState;
use crate::auth::Principal;
use crate::connector_accounts::views;
use crate::http::{Refusal, forbidden, not_found, refuse, tenant_ctx};
use crate::plugins::scoped;
use crate::skills::seen_agent;
use crate::workspace::{failure, viewer};

/// The agent's MCP servers, oldest first.
async fn servers(
    app: &AppState,
    ctx: &TenantCtx,
    viewer: &Viewer,
    agent: &AgentId,
) -> Result<Vec<AgentMcpServerView>, Refusal> {
    let accounts: Vec<ConnectorAccount> = app
        .db
        .agent_connector_accounts(ctx, agent)
        .await
        .map_err(|e| failure(&e))?
        .into_iter()
        .filter(|account| account.plugin == MCP_ID)
        .collect();
    let choices = app
        .db
        .agent_connector_choices(ctx, agent)
        .await
        .map_err(|e| failure(&e))?;
    let choice_of = |account: &ConnectorAccount| -> Option<&ConnectorChoice> {
        choices.iter().find(|c| c.account == account.id)
    };
    // One that is switched off takes no place: the workspace's of the same name is the agent's.
    let own_on: Vec<&ConnectorAccount> = accounts
        .iter()
        .filter(|a| matches!(a.scope, ConnectorScope::Agents(_)))
        .filter(|a| choice_of(a).is_none_or(|c| c.enabled))
        .collect();
    let shown = views(app, ctx, &accounts, viewer).await?;
    Ok(accounts
        .iter()
        .zip(shown)
        .map(|(account, server)| {
            let choice = choice_of(account);
            let replaced_by = (account.scope == ConnectorScope::Shared)
                .then(|| {
                    own_on
                        .iter()
                        .find(|own| shadows(&scoped(own).account, &scoped(account).account))
                        .map(|own| own.id.to_string())
                })
                .flatten();
            AgentMcpServerView {
                server,
                enabled: choice.is_none_or(|c| c.enabled),
                tools: choice.and_then(|c| c.tools.clone()),
                replaced_by,
            }
        })
        .collect())
}

/// One of the agent's servers, as the choice is made: the agent must reach it and it must be an
/// MCP server. Anything else is the same 404 as one that does not exist.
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
        .find(|account| account.id == id && account.plugin == MCP_ID)
        .ok_or_else(|| not_found("MCP server"))
}

async fn one(
    app: &AppState,
    ctx: &TenantCtx,
    viewer: &Viewer,
    agent: &AgentId,
    id: &ConnectorAccountId,
) -> Result<Json<AgentMcpServerView>, Refusal> {
    servers(app, ctx, viewer, agent)
        .await?
        .into_iter()
        .find(|s| s.server.id == id.as_str())
        .map(Json)
        .ok_or_else(|| not_found("MCP server"))
}

fn manage_only(manages: bool) -> Result<(), Refusal> {
    if manages {
        Ok(())
    } else {
        Err(forbidden(
            "only the agent's creator or an admin may choose its MCP servers",
        ))
    }
}

/// `GET /v1/agents/{id}/mcp-servers`.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<AgentMcpServersList>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, _) = seen_agent(&app, &ctx, &viewer, id).await?;
    Ok(Json(AgentMcpServersList {
        items: servers(&app, &ctx, &viewer, &agent).await?,
    }))
}

/// `PUT /v1/agents/{id}/mcp-servers/{account}`: offers the server to the agent, or stops.
pub(crate) async fn set(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, account)): Path<(String, String)>,
    Json(body): Json<SetAgentMcpServerRequest>,
) -> Result<Json<AgentMcpServerView>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, manages) = seen_agent(&app, &ctx, &viewer, id).await?;
    manage_only(manages)?;
    let account = reached(&app, &ctx, &agent, account).await?;
    app.db
        .set_agent_connector_enabled(&ctx, &agent, &account.id, body.enabled)
        .await
        .map_err(|e| failure(&e))?;
    one(&app, &ctx, &viewer, &agent, &account.id).await
}

/// `GET /v1/agents/{id}/mcp-servers/{account}/tools`: what the server offers, for choosing. The
/// server is asked first, so a list not read yet is read; one that does not answer is a 400 with
/// the reason.
pub(crate) async fn tools(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, account)): Path<(String, String)>,
) -> Result<Json<McpToolsList>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, manages) = seen_agent(&app, &ctx, &viewer, id).await?;
    manage_only(manages)?;
    let account = reached(&app, &ctx, &agent, account).await?;
    app.plugins
        .probe(&app.db, &ctx, &account)
        .await
        .map_err(|why| refuse(StatusCode::BAD_REQUEST, "server_unreachable", &why))?;
    Ok(Json(McpToolsList {
        items: app
            .plugins
            .account_tools(&account)
            .into_iter()
            .map(|(name, description)| McpToolView { name, description })
            .collect(),
    }))
}

/// `PUT /v1/agents/{id}/mcp-servers/{account}/tools`: limits what the agent gets from the server
/// to the tools listed, or to every one with `null`.
pub(crate) async fn set_tools(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, account)): Path<(String, String)>,
    Json(body): Json<SetAgentMcpToolsRequest>,
) -> Result<Json<AgentMcpServerView>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, manages) = seen_agent(&app, &ctx, &viewer, id).await?;
    manage_only(manages)?;
    let account = reached(&app, &ctx, &agent, account).await?;
    app.db
        .set_agent_connector_tools(&ctx, &agent, &account.id, body.tools.as_deref())
        .await
        .map_err(|e| failure(&e))?;
    one(&app, &ctx, &viewer, &agent, &account.id).await
}
