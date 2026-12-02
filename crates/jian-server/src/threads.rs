//! Threads: `/v1/threads`. A thread is the owner and one agent (`dm`) or several (`group`); who is
//! in it is fixed when it starts. Starting one with an agent that is not there is a 404 of the
//! agent.

pub(crate) mod attachments;
pub(crate) mod messages;
pub(crate) mod summary;
pub(crate) mod views;

use axum::extract::DefaultBodyLimit;
use axum::{Router, routing};

use crate::http::MAX_SMALL_BODY;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_core::ThreadKind;
use jian_protocol::client::DeltaPayload;
use jian_protocol::threads::{
    AddThreadAgentRequest, CreateThreadRequest, RenameThreadRequest, ThreadSummary, ThreadsPage,
};
use jian_store::{AgentId, NewThread, ThreadId};
use serde::Deserialize;

use crate::AppState;
use crate::events::announce::announce;
use crate::http::auth::Principal;
use crate::http::shared::{DEFAULT_PAGE, cursor, failure};
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};
use crate::threads::views::thread_view;

#[derive(Deserialize)]
pub(crate) struct ListQuery {
    cursor: Option<String>,
    limit: Option<u32>,
}

fn bad(why: &str) -> Refusal {
    refuse(StatusCode::BAD_REQUEST, "invalid_input", why)
}

/// `GET /v1/threads`: the home's threads, newest first.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Query(query): Query<ListQuery>,
) -> Result<Json<ThreadsPage>, Refusal> {
    require_owner(&principal)?;
    let before = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let page = app
        .db
        .list_threads(&ctx, None, before, query.limit.unwrap_or(DEFAULT_PAGE))
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(ThreadsPage {
        items: page.items.iter().map(thread_view).collect(),
        next_cursor: page.next.map(|n| n.to_string()),
    }))
}

/// `POST /v1/threads`: a direct chat or a group.
pub(crate) async fn create(
    State(app): State<AppState>,
    principal: Principal,
    Json(body): Json<CreateThreadRequest>,
) -> Result<(StatusCode, Json<ThreadSummary>), Refusal> {
    require_owner(&principal)?;
    let Some(kind @ (ThreadKind::Dm | ThreadKind::Group)) = ThreadKind::parse(&body.kind) else {
        return Err(bad("a thread is a dm or a group"));
    };
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let new = NewThread {
        kind,
        title: body.title,
        agents: body.agents.into_iter().map(AgentId::new).collect(),
    };
    let thread = app
        .db
        .create_thread(&ctx, &new)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("agent"))?;
    let view = thread_view(&thread);
    announce(&app, &ctx, DeltaPayload::ThreadUpdated(view.clone())).await;
    Ok((StatusCode::CREATED, Json(view)))
}

/// `GET /v1/threads/{id}`.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ThreadSummary>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread = app
        .db
        .thread(&ctx, &ThreadId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("thread"))?;
    Ok(Json(thread_view(&thread)))
}

/// `PATCH /v1/threads/{id}`: a group is renamed.
pub(crate) async fn rename(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<RenameThreadRequest>,
) -> Result<Json<ThreadSummary>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread = app
        .db
        .rename_group(&ctx, &ThreadId::new(id), &body.title)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("thread"))?;
    let view = thread_view(&thread);
    announce(&app, &ctx, DeltaPayload::ThreadUpdated(view.clone())).await;
    Ok(Json(view))
}

/// `DELETE /v1/threads/{id}`: a group is put away: what was going on in it stops, and nothing new
/// can start.
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<StatusCode, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread_id = ThreadId::new(id);
    let thread = app
        .db
        .archive_group(&ctx, &thread_id)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("thread"))?;
    let runs = app
        .db
        .list_runs(&ctx, &thread_id, 100)
        .await
        .map_err(|e| failure(&e))?;
    for run in runs.iter().filter(|run| !run.state.is_terminal()) {
        if let Err(error) = app.db.request_run_stop(&ctx, &thread_id, &run.id).await {
            tracing::warn!(%error, "could not stop a run of a group put away");
        }
    }
    // `archived` tells every window to drop it.
    announce(
        &app,
        &ctx,
        DeltaPayload::ThreadUpdated(thread_view(&thread)),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /v1/threads/{id}/agents`: an agent joins a group.
pub(crate) async fn add_agent(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<AddThreadAgentRequest>,
) -> Result<Json<ThreadSummary>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread = app
        .db
        .add_group_agent(&ctx, &ThreadId::new(id), &AgentId::new(body.agent_id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("thread or agent"))?;
    let view = thread_view(&thread);
    announce(&app, &ctx, DeltaPayload::ThreadUpdated(view.clone())).await;
    Ok(Json(view))
}

/// `DELETE /v1/threads/{id}/agents/{agent_id}`: an agent leaves a group.
pub(crate) async fn remove_agent(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, agent_id)): Path<(String, String)>,
) -> Result<StatusCode, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread_id = ThreadId::new(id);
    let gone = app
        .db
        .remove_group_agent(&ctx, &thread_id, &AgentId::new(agent_id))
        .await
        .map_err(|e| failure(&e))?;
    if !gone {
        return Err(not_found("agent in the thread"));
    }
    if let Some(thread) = app
        .db
        .thread(&ctx, &thread_id)
        .await
        .map_err(|e| failure(&e))?
    {
        announce(
            &app,
            &ctx,
            DeltaPayload::ThreadUpdated(thread_view(&thread)),
        )
        .await;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// The most bytes the body of a message route may have. A message may carry up to 64 KiB of text,
/// which JSON escaping can double.
const MAX_MESSAGE_BODY: usize = 160 * 1024;

/// The threads' routes, with their messages and attachments.
pub(crate) fn routes() -> Router<AppState> {
    let small = Router::new()
        .route("/v1/threads", routing::get(list).post(create))
        .route(
            "/v1/threads/{id}",
            routing::get(get).patch(rename).delete(delete),
        )
        .route("/v1/threads/{id}/agents", routing::post(add_agent))
        .route(
            "/v1/threads/{id}/agents/{agent_id}",
            routing::delete(remove_agent),
        )
        .route(
            "/v1/threads/{id}/attachments/{attachment_id}",
            routing::get(attachments::download).delete(attachments::delete),
        )
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY));
    let texts = Router::new()
        .route(
            "/v1/threads/{id}/messages",
            routing::get(messages::list).post(messages::post),
        )
        .route(
            "/v1/threads/{id}/messages/{message_id}",
            routing::patch(messages::edit).delete(messages::delete),
        )
        .layer(DefaultBodyLimit::max(MAX_MESSAGE_BODY));
    // The upload's body is read by the handler, up to its own limit.
    let uploads = Router::new()
        .route(
            "/v1/threads/{id}/attachments",
            routing::post(attachments::upload),
        )
        .layer(DefaultBodyLimit::disable());
    small.merge(texts).merge(uploads)
}
