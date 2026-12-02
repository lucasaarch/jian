//! An agent's memories: `/v1/agents/{id}/memories*`.
//!
//! Whoever is signed in to the home reads and changes every memory of its agents. A `thread`
//! narrows a read to what may come into that conversation. An agent or thread that does not exist
//! is a 404.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_protocol::memories::{MemoriesPage, MemoryOriginView, MemoryView, WriteMemoryRequest};
use jian_store::{AgentId, Memory, MemoryQuery, MemoryWrite, RecallScope, TenantCtx};
use serde::Deserialize;

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::records::{DEFAULT_PAGE, failure, now_ms, number, seen_agent, seen_thread};
use crate::http::{Refusal, not_found, require_owner, tenant_ctx};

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

/// The agent and what of its memories a read covers: those that may come into `thread`, or all.
async fn readable(
    app: &AppState,
    ctx: &TenantCtx,
    id: String,
    thread: Option<String>,
) -> Result<(AgentId, RecallScope), Refusal> {
    let agent = seen_agent(app, ctx, id).await?;
    let scope = match thread {
        Some(thread) => RecallScope::Thread(seen_thread(app, ctx, thread).await?),
        None => RecallScope::Everything,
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
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, scope) = readable(&app, &ctx, id, query.thread).await?;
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
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (agent, scope) = readable(&app, &ctx, id, query.thread).await?;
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
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    let origin = match body.thread {
        Some(thread) => Some(seen_thread(&app, &ctx, thread).await?),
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
    require_owner(&principal)?;
    let expected = number(query.expected_version.as_deref(), "expected version")?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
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
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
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
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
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
