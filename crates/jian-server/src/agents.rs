//! A home's agents: `/v1/agents*`. Whoever is signed in to the home sees and changes every one
//! of them; one that does not exist is a 404.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_core::AgentRole;
use jian_protocol::threads::{
    AgentSummary, AgentsPage, CreateAgentRequest, ThreadsPage, UpdateAgentRequest,
};
use jian_store::{AgentId, AgentPatch, NewAgent};
use serde::Deserialize;

use crate::AppState;
use crate::auth::Principal;
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};
use crate::workspace::{DEFAULT_PAGE, agent_view, cursor, failure, thread_view};

#[derive(Deserialize)]
pub(crate) struct ListQuery {
    cursor: Option<String>,
    limit: Option<u32>,
}

fn role(text: &str) -> Result<AgentRole, Refusal> {
    AgentRole::parse(text).ok_or_else(|| {
        refuse(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "that role is not one this gateway has",
        )
    })
}

/// `GET /v1/agents`: the home's agents.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Query(query): Query<ListQuery>,
) -> Result<Json<AgentsPage>, Refusal> {
    require_owner(&principal)?;
    let after = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let page = app
        .db
        .list_agents(&ctx, after, query.limit.unwrap_or(DEFAULT_PAGE))
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(AgentsPage {
        items: page.items.iter().map(agent_view).collect(),
        next_cursor: page.next.map(|n| n.to_string()),
    }))
}

/// `POST /v1/agents`.
pub(crate) async fn create(
    State(app): State<AppState>,
    principal: Principal,
    Json(body): Json<CreateAgentRequest>,
) -> Result<(StatusCode, Json<AgentSummary>), Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let new = NewAgent {
        name: body.name,
        description: body.description.unwrap_or_default(),
        role: body.role.as_deref().map(role).transpose()?,
        instructions: body.instructions.unwrap_or_default(),
        avatar: body.avatar.filter(|a| !a.is_empty()),
    };
    let agent = app
        .db
        .create_agent(&ctx, &new)
        .await
        .map_err(|e| failure(&e))?;
    Ok((StatusCode::CREATED, Json(agent_view(&agent))))
}

/// `GET /v1/agents/{id}`.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<AgentSummary>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = app
        .db
        .agent(&ctx, &AgentId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("agent"))?;
    Ok(Json(agent_view(&agent)))
}

/// `PATCH /v1/agents/{id}`.
pub(crate) async fn update(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<UpdateAgentRequest>,
) -> Result<Json<AgentSummary>, Refusal> {
    require_owner(&principal)?;
    let patch = AgentPatch {
        name: body.name,
        description: body.description,
        instructions: body.instructions,
        avatar: body.avatar.map(|a| Some(a).filter(|a| !a.is_empty())),
    };
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = app
        .db
        .update_agent(&ctx, &AgentId::new(id), &patch)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("agent"))?;
    Ok(Json(agent_view(&agent)))
}

/// `POST /v1/agents/{id}/archive`.
pub(crate) async fn archive(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<AgentSummary>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = app
        .db
        .archive_agent(&ctx, &AgentId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("agent"))?;
    Ok(Json(agent_view(&agent)))
}

/// `GET /v1/agents/{id}/threads`: entering an agent. Its threads.
pub(crate) async fn threads(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<ListQuery>,
) -> Result<Json<ThreadsPage>, Refusal> {
    require_owner(&principal)?;
    let before = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let page = app
        .db
        .list_agent_threads(
            &ctx,
            &AgentId::new(id),
            before,
            query.limit.unwrap_or(DEFAULT_PAGE),
        )
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("agent"))?;
    Ok(Json(ThreadsPage {
        items: page.items.iter().map(thread_view).collect(),
        next_cursor: page.next.map(|n| n.to_string()),
    }))
}
