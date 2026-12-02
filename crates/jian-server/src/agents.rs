//! A home's agents: `/v1/agents*`. Whoever is signed in to the home sees and changes every one
//! of them; one that does not exist is a 404.

pub(crate) mod events;
pub(crate) mod memories;
pub(crate) mod objectives;
pub(crate) mod subagents;

use axum::extract::DefaultBodyLimit;
use axum::{Router, routing};

use crate::http::MAX_SMALL_BODY;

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
use crate::http::auth::Principal;
use crate::http::shared::{DEFAULT_PAGE, cursor, failure};
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};
use crate::threads::views::{agent_view, thread_view};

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

/// The most bytes the body that makes or changes an agent, a memory or a schedule may have: an
/// avatar (100 kB) and 20,000 characters of text at their widest in JSON, with room for the rest.
pub(crate) const MAX_AGENT_BODY: usize = 256 * 1024;

/// The agents' routes, with their memories, events, objectives and sub-agents.
pub(crate) fn routes() -> Router<AppState> {
    let small = Router::new()
        .route("/v1/agents/{id}/archive", routing::post(archive))
        .route("/v1/agents/{id}/threads", routing::get(threads))
        .route("/v1/agents/{id}/memories", routing::get(memories::list))
        .route(
            "/v1/agents/{id}/memories/{key}/links/{other}",
            routing::put(memories::link).delete(memories::unlink),
        )
        .route("/v1/agents/{id}/events", routing::post(events::post))
        .route(
            "/v1/agents/{id}/proactivity",
            routing::get(events::get_proactivity).put(events::put_proactivity),
        )
        .route(
            "/v1/threads/{id}/agents/{agent_id}/objective",
            routing::get(objectives::get)
                .put(objectives::put)
                .delete(objectives::cancel),
        )
        .route("/v1/threads/{id}/subagents", routing::get(subagents::list))
        .route(
            "/v1/threads/{id}/subagents/{child_id}/stop",
            routing::post(subagents::stop),
        )
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY));
    let records = Router::new()
        .route("/v1/agents", routing::get(list).post(create))
        .route("/v1/agents/{id}", routing::get(get).patch(update))
        .route(
            "/v1/agents/{id}/memories/{key}",
            routing::get(memories::get)
                .put(memories::put)
                .delete(memories::delete),
        )
        .layer(DefaultBodyLimit::max(MAX_AGENT_BODY));
    small.merge(records)
}
