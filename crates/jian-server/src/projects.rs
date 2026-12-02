//! Projects: `/v1/projects*` and the project a thread is in, `/v1/threads/{id}/project`. Files
//! and repositories are in `project_files` and `project_repos`.
//!
//! Whoever is signed in to the home sees and changes every project; one that does not exist is a
//! 404.

pub(crate) mod events;
pub(crate) mod files;
pub(crate) mod repos;

use axum::extract::DefaultBodyLimit;
use axum::{Router, routing};

use crate::http::MAX_SMALL_BODY;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_protocol::projects::{
    CreateProjectRequest, ProjectThreadsPage, ProjectView, ProjectsPage, ThreadProject,
    ThreadProjectRequest, UpdateProjectRequest,
};
use jian_store::{NewProject, ProjectId, ProjectPatch, ThreadId};
use serde::Deserialize;

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::shared::{DEFAULT_PAGE, cursor, failure};
use crate::http::{Refusal, not_found, require_owner, tenant_ctx};
use crate::projects::events::{announce_gone, announce_thread, announce_updated, project_view};
use crate::threads::views::thread_view;

#[derive(Deserialize)]
pub(crate) struct ListQuery {
    cursor: Option<String>,
    limit: Option<u32>,
}

/// `GET /v1/projects`: the home's projects.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Query(query): Query<ListQuery>,
) -> Result<Json<ProjectsPage>, Refusal> {
    require_owner(&principal)?;
    let after = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let page = app
        .db
        .list_projects(&ctx, after, query.limit.unwrap_or(DEFAULT_PAGE))
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(ProjectsPage {
        next_cursor: page.next.map(|n| n.to_string()),
        items: page.items.iter().map(project_view).collect(),
    }))
}

/// `POST /v1/projects`.
pub(crate) async fn create(
    State(app): State<AppState>,
    principal: Principal,
    Json(body): Json<CreateProjectRequest>,
) -> Result<(StatusCode, Json<ProjectView>), Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    app.db
        .check_disk_quota(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    let project = app
        .db
        .create_project(
            &ctx,
            &NewProject {
                name: body.name,
                description: body.description,
                instructions: body.instructions,
                icon: body.icon,
                color: body.color,
            },
        )
        .await
        .map_err(|e| failure(&e))?;
    announce_updated(&app, &ctx, &project).await;
    Ok((StatusCode::CREATED, Json(project_view(&project))))
}

/// `GET /v1/projects/{id}`.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ProjectView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    app.db
        .project(&ctx, &ProjectId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .map(|p| Json(project_view(&p)))
        .ok_or_else(|| not_found("project"))
}

/// `PATCH /v1/projects/{id}`.
pub(crate) async fn update(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<UpdateProjectRequest>,
) -> Result<Json<ProjectView>, Refusal> {
    require_owner(&principal)?;
    let patch = ProjectPatch {
        name: body.name,
        description: body.description,
        instructions: body.instructions,
        icon: body.icon.map(|i| Some(i).filter(|i| !i.is_empty())),
        color: body.color.map(|c| Some(c).filter(|c| !c.is_empty())),
    };
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let id = ProjectId::new(id);
    let project = app
        .db
        .update_project(&ctx, &id, &patch)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("project"))?;
    announce_updated(&app, &ctx, &project).await;
    Ok(Json(project_view(&project)))
}

/// `DELETE /v1/projects/{id}`. The threads in it stay.
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<StatusCode, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let id = ProjectId::new(id);
    let gone = app
        .db
        .delete_project(&ctx, &id)
        .await
        .map_err(|e| failure(&e))?;
    if !gone {
        return Err(not_found("project"));
    }
    announce_gone(&app, &ctx, &id).await;
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /v1/projects/{id}/threads`: the threads in the project.
pub(crate) async fn threads(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<ListQuery>,
) -> Result<Json<ProjectThreadsPage>, Refusal> {
    require_owner(&principal)?;
    let before = cursor(query.cursor.as_deref())?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let page = app
        .db
        .list_project_threads(
            &ctx,
            &ProjectId::new(id),
            before,
            query.limit.unwrap_or(DEFAULT_PAGE),
        )
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("project"))?;
    Ok(Json(ProjectThreadsPage {
        items: page.items.iter().map(thread_view).collect(),
        next_cursor: page.next.map(|n| n.to_string()),
    }))
}

/// `GET /v1/threads/{id}/project`.
pub(crate) async fn of_thread(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ThreadProject>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let project = app
        .db
        .thread_project(&ctx, &ThreadId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("thread"))?;
    Ok(Json(ThreadProject {
        project: project.as_ref().map(project_view),
    }))
}

/// `PUT /v1/threads/{id}/project`: puts the thread in a project, or in none. It leaves the project
/// it was in: a thread is in one at most.
pub(crate) async fn set_for_thread(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<ThreadProjectRequest>,
) -> Result<Json<ThreadProject>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let thread = ThreadId::new(id);
    let project = body.project_id.map(ProjectId::new);
    let moved = app
        .db
        .set_thread_project(&ctx, &thread, project.as_ref())
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("thread or project"))?;
    if moved.from != moved.to {
        if let Some(from) = &moved.from {
            announce_thread(&app, &ctx, from, &thread, false).await;
        }
        if let Some(to) = &moved.to {
            announce_thread(&app, &ctx, to, &thread, true).await;
        }
    }
    of_thread(State(app), principal, Path(thread.to_string())).await
}

/// The projects' routes: the projects, their repositories and their files.
pub(crate) fn routes() -> Router<AppState> {
    let small = Router::new()
        .route("/v1/projects", routing::get(list).post(create))
        .route(
            "/v1/projects/{id}",
            routing::get(get).patch(update).delete(delete),
        )
        .route("/v1/projects/{id}/threads", routing::get(threads))
        .route(
            "/v1/projects/{id}/repositories",
            routing::get(repos::list).post(repos::attach),
        )
        .route(
            "/v1/projects/{id}/repositories/{repository_id}",
            routing::delete(repos::detach),
        )
        .route(
            "/v1/projects/{id}/files/{file_id}",
            routing::get(files::download).delete(files::delete),
        )
        .route(
            "/v1/threads/{id}/project",
            routing::get(of_thread).put(set_for_thread),
        )
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY));
    // A file is held in memory up to its limit, and the body is read by the handler, which
    // answers a clear 413 (the layer would answer plain text).
    let uploads = Router::new()
        .route(
            "/v1/projects/{id}/files",
            routing::get(files::list).post(files::upload),
        )
        .layer(DefaultBodyLimit::disable());
    small.merge(uploads)
}
