//! An agent's memories: `/v1/agents/{id}/memories*`.
//!
//! Who manages the agent reads every memory and is the only one who changes them: what a person
//! writes is told in every conversation. Who only sees the agent reads what it could tell them
//! anyway, so they name a `thread` of theirs and get what may come into it; without one it is a
//! 403, whatever is there. One who does not see the agent gets a 404 for every path, the same as
//! for an id that never existed. `thread` (the recall scope) and the origin of a write must be
//! threads the caller sees, for the same reason.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_protocol::memories::{MemoriesPage, MemoryOriginView, MemoryView, WriteMemoryRequest};
use jian_store::{
    AgentId, Memory, MemoryQuery, MemoryWrite, RecallScope, TenantCtx, ThreadId, Viewer,
};
use serde::Deserialize;

use crate::AppState;
use crate::auth::Principal;
use crate::http::{Refusal, forbidden, not_found, tenant_ctx};
use crate::skills;
use crate::workspace::{DEFAULT_PAGE, failure, now_ms, number, viewer};

#[derive(Deserialize)]
pub(crate) struct ListQuery {
    q: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
    /// The thread the memories are for: what its people were not told is left out.
    thread: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct OneQuery {
    /// As for a list.
    thread: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct VersionQuery {
    #[serde(rename = "expectedVersion")]
    expected_version: Option<String>,
}

fn view(memory: Memory, links: Vec<String>) -> MemoryView {
    MemoryView {
        key: memory.key,
        content: memory.content,
        version: memory.version,
        expires_at: memory.expires_at,
        origin: MemoryOriginView {
            thread: memory.origin.thread.map(|t| t.to_string()),
            kind: memory.origin.kind.as_str().to_owned(),
            participants: memory.origin.participants,
        },
        links,
        created_at: memory.created_at,
        updated_at: memory.updated_at,
    }
}

/// The agent's id, once the caller is known to see it.
pub(crate) async fn seen_agent(
    app: &AppState,
    ctx: &TenantCtx,
    viewer: &Viewer,
    id: String,
) -> Result<AgentId, Refusal> {
    let id = AgentId::new(id);
    app.db
        .agent(ctx, viewer, &id)
        .await
        .map_err(|e| failure(&e))?
        .map(|_| id)
        .ok_or_else(|| not_found("agent"))
}

/// A thread the caller sees, or the 404 of one that does not exist.
pub(crate) async fn seen_thread(
    app: &AppState,
    ctx: &TenantCtx,
    viewer: &Viewer,
    id: String,
) -> Result<ThreadId, Refusal> {
    let id = ThreadId::new(id);
    app.db
        .thread(ctx, viewer, &id)
        .await
        .map_err(|e| failure(&e))?
        .map(|_| id)
        .ok_or_else(|| not_found("thread"))
}

/// The agent, once the caller is known to see it and to manage it.
async fn managed(
    app: &AppState,
    ctx: &TenantCtx,
    viewer: &Viewer,
    id: String,
) -> Result<AgentId, Refusal> {
    let (agent, manages) = skills::seen_agent(app, ctx, viewer, id).await?;
    if !manages {
        return Err(forbidden(
            "only the agent's creator or an admin may change its memories",
        ));
    }
    Ok(agent)
}

/// The agent and what of its memories the caller may read, once they are known to see it.
async fn readable(
    app: &AppState,
    ctx: &TenantCtx,
    viewer: &Viewer,
    id: String,
    thread: Option<String>,
) -> Result<(AgentId, RecallScope), Refusal> {
    let (agent, manages) = skills::seen_agent(app, ctx, viewer, id).await?;
    let scope = match thread {
        Some(thread) => RecallScope::Thread(seen_thread(app, ctx, viewer, thread).await?),
        None if manages => RecallScope::Everything,
        None => {
            return Err(forbidden(
                "only the agent's creator or an admin may read all its memories: name a thread",
            ));
        }
    };
    Ok((agent, scope))
}

async fn one(
    app: &AppState,
    ctx: &TenantCtx,
    agent: &AgentId,
    key: &str,
) -> Result<MemoryView, Refusal> {
    let now = now_ms();
    let memory = app
        .db
        .memory(ctx, agent, key, now)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("memory"))?;
    let links = app
        .db
        .memory_links(ctx, agent, key, now)
        .await
        .map_err(|e| failure(&e))?;
    Ok(view(memory, links))
}

/// `GET /v1/agents/{id}/memories`.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<ListQuery>,
) -> Result<Json<MemoriesPage>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, scope) = readable(&app, &ctx, &viewer, id, query.thread).await?;
    let page = app
        .db
        .list_memories(
            &ctx,
            &agent,
            &MemoryQuery {
                scope,
                search: query.q,
                after: query.cursor,
                limit: query.limit.unwrap_or(DEFAULT_PAGE),
            },
            now_ms(),
        )
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(MemoriesPage {
        items: page
            .items
            .into_iter()
            .map(|m| view(m, Vec::new()))
            .collect(),
        next_cursor: page.next,
    }))
}

/// `GET /v1/agents/{id}/memories/{key}`.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, key)): Path<(String, String)>,
    Query(query): Query<OneQuery>,
) -> Result<Json<MemoryView>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, scope) = readable(&app, &ctx, &viewer, id, query.thread).await?;
    let RecallScope::Thread(thread) = scope else {
        return Ok(Json(one(&app, &ctx, &agent, &key).await?));
    };
    let now = now_ms();
    let here = async |key: &str| {
        app.db
            .recallable_memory(&ctx, &agent, &thread, key, now)
            .await
            .map_err(|e| failure(&e))
    };
    let memory = here(&key).await?.ok_or_else(|| not_found("memory"))?;
    // A key says something too, so a link to what may not come here is not told of.
    let mut links = Vec::new();
    let linked = app.db.memory_links(&ctx, &agent, &key, now).await;
    for other in linked.map_err(|e| failure(&e))? {
        if here(&other).await?.is_some() {
            links.push(other);
        }
    }
    Ok(Json(view(memory, links)))
}

/// `PUT /v1/agents/{id}/memories/{key}`: writes it, over `expectedVersion` when given (409 if it
/// changed).
pub(crate) async fn put(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, key)): Path<(String, String)>,
    Json(body): Json<WriteMemoryRequest>,
) -> Result<Json<MemoryView>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = managed(&app, &ctx, &viewer, id).await?;
    let origin = match body.thread {
        Some(thread) => Some(seen_thread(&app, &ctx, &viewer, thread).await?),
        None => None,
    };
    app.db
        .check_disk_quota(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    app.db
        .write_memory(
            &ctx,
            &agent,
            &key,
            &MemoryWrite {
                content: body.content,
                expected_version: body.expected_version,
                flash_hours: body.flash_hours,
                origin,
            },
            now_ms(),
        )
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(one(&app, &ctx, &agent, &key).await?))
}

/// `DELETE /v1/agents/{id}/memories/{key}`, over `?expectedVersion=` when given.
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, key)): Path<(String, String)>,
    Query(query): Query<VersionQuery>,
) -> Result<StatusCode, Refusal> {
    let viewer = viewer(&principal)?;
    let expected = number(query.expected_version.as_deref(), "expected version")?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = managed(&app, &ctx, &viewer, id).await?;
    let gone = app
        .db
        .delete_memory(&ctx, &agent, &key, expected, now_ms())
        .await
        .map_err(|e| failure(&e))?;
    if gone {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(not_found("memory"))
    }
}

/// `PUT /v1/agents/{id}/memories/{key}/links/{other}`.
pub(crate) async fn link(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, key, other)): Path<(String, String, String)>,
) -> Result<Json<MemoryView>, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = managed(&app, &ctx, &viewer, id).await?;
    app.db
        .link_memories(&ctx, &agent, &key, &other, now_ms())
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(one(&app, &ctx, &agent, &key).await?))
}

/// `DELETE /v1/agents/{id}/memories/{key}/links/{other}`.
pub(crate) async fn unlink(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, key, other)): Path<(String, String, String)>,
) -> Result<StatusCode, Refusal> {
    let viewer = viewer(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = managed(&app, &ctx, &viewer, id).await?;
    let removed = app
        .db
        .unlink_memories(&ctx, &agent, &key, &other)
        .await
        .map_err(|e| failure(&e))?;
    if removed {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(not_found("link"))
    }
}
