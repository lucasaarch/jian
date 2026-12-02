//! Artifacts: `/v1/artifacts*`. The folders are in `artifact_folders`.
//!
//! Every artifact of a home is its owner's: whoever is signed in sees and changes all of them, and
//! one that does not exist is a 404. Agents write through their tools, not these routes; the
//! owner's own edits arrive as a save of the whole source (`PUT .../content`, which the editor
//! repeats as it autosaves) or as exact-text edits.

pub(crate) mod events;
pub(crate) mod export;
pub(crate) mod folders;
pub(crate) mod frame;
pub(crate) mod office;
#[cfg(feature = "public-artifacts")]
pub(crate) mod pass;
#[cfg(feature = "public-artifacts")]
pub(crate) mod public;
pub(crate) mod share;

use axum::extract::DefaultBodyLimit;
use axum::{Router, routing};

use crate::http::MAX_SMALL_BODY;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use jian_core::{ArtifactKind, MAX_SOURCE_EDITS, SourceEdit};
use jian_protocol::artifacts::{
    ArtifactDetail, ArtifactVersionsList, ArtifactsPage, CreateArtifactRequest,
    EditArtifactRequest, SaveArtifactRequest, UpdateArtifactRequest,
};
use jian_store::{
    Artifact, ArtifactActor, ArtifactFilter, ArtifactFolderId, ArtifactId, ArtifactVersion,
    NewArtifact, ProjectId, TenantCtx, ThreadId,
};
use serde::Deserialize;

use crate::AppState;
use crate::artifacts::events::{
    announce_created, announce_gone, announce_updated, announce_version, artifact_view,
    version_info_view, version_view,
};
use crate::http::auth::Principal;
use crate::http::records::{DEFAULT_PAGE, cursor, failure};
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListQuery {
    cursor: Option<String>,
    limit: Option<u32>,
    thread_id: Option<String>,
    project_id: Option<String>,
    folder_id: Option<String>,
    unfiled: Option<bool>,
    pinned: Option<bool>,
    kind: Option<String>,
    q: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct VersionQuery {
    version: Option<i32>,
}

fn invalid(why: &str) -> Refusal {
    refuse(StatusCode::BAD_REQUEST, "invalid_input", why)
}

fn kind_of(text: &str) -> Result<ArtifactKind, Refusal> {
    ArtifactKind::parse(text).ok_or_else(|| {
        invalid("an artifact's kind is html, react, markdown, mermaid, deck, sheet or diagram")
    })
}

/// The home a route acts in, once the caller is known to be its owner.
async fn home(app: &AppState, principal: &Principal) -> Result<TenantCtx, Refusal> {
    require_owner(principal)?;
    tenant_ctx(app, &principal.tenant).await
}

async fn detail(
    app: &AppState,
    ctx: &TenantCtx,
    artifact: &Artifact,
    version: Option<i32>,
) -> Result<ArtifactDetail, Refusal> {
    let version = app
        .db
        .artifact_version(ctx, ArtifactActor::Owner, &artifact.id, version)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact version"))?;
    Ok(ArtifactDetail {
        artifact: artifact_view(artifact),
        version: version_view(&version),
    })
}

/// `GET /v1/artifacts`: the home's, newest first.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    Query(query): Query<ListQuery>,
) -> Result<Json<ArtifactsPage>, Refusal> {
    let ctx = home(&app, &principal).await?;
    let before = cursor(query.cursor.as_deref())?;
    let filter = ArtifactFilter {
        thread: query.thread_id.map(ThreadId::new),
        project: query.project_id.map(ProjectId::new),
        folder: query.folder_id.map(ArtifactFolderId::new),
        unfiled: query.unfiled.unwrap_or(false),
        pinned: query.pinned,
        kind: query.kind.as_deref().map(kind_of).transpose()?,
        query: query.q,
    };
    let page = app
        .db
        .list_artifacts(
            &ctx,
            ArtifactActor::Owner,
            &filter,
            before,
            query.limit.unwrap_or(DEFAULT_PAGE),
        )
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(ArtifactsPage {
        next_cursor: page.next.map(|n| n.to_string()),
        items: page.items.iter().map(artifact_view).collect(),
    }))
}

/// `POST /v1/artifacts`: the owner makes one, in a thread or a project of the home.
pub(crate) async fn create(
    State(app): State<AppState>,
    principal: Principal,
    Json(body): Json<CreateArtifactRequest>,
) -> Result<(StatusCode, Json<ArtifactDetail>), Refusal> {
    let ctx = home(&app, &principal).await?;
    let kind = kind_of(&body.kind)?;
    app.db
        .check_disk_quota(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    let (artifact, _) = app
        .db
        .create_artifact(
            &ctx,
            ArtifactActor::Owner,
            &NewArtifact {
                kind,
                title: body.title,
                content: body.content,
                thread: body.thread_id.map(ThreadId::new),
                project: body.project_id.map(ProjectId::new),
            },
        )
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("thread or project"))?;
    announce_created(&app, &ctx, &artifact).await;
    let detail = detail(&app, &ctx, &artifact, None).await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

/// `GET /v1/artifacts/{id}`: with its latest version, or the one `?version=` names.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Query(query): Query<VersionQuery>,
) -> Result<Json<ArtifactDetail>, Refusal> {
    let ctx = home(&app, &principal).await?;
    let artifact = app
        .db
        .artifact(&ctx, ArtifactActor::Owner, &ArtifactId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    Ok(Json(detail(&app, &ctx, &artifact, query.version).await?))
}

/// `PATCH /v1/artifacts/{id}`: title, folder and pin.
pub(crate) async fn update(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<UpdateArtifactRequest>,
) -> Result<Json<jian_protocol::artifacts::ArtifactView>, Refusal> {
    let ctx = home(&app, &principal).await?;
    let id = ArtifactId::new(id);
    let gone = || not_found("artifact");
    let mut latest: Option<Artifact> = None;
    if let Some(title) = &body.title {
        latest = app
            .db
            .rename_artifact(&ctx, &id, title)
            .await
            .map_err(|e| failure(&e))?;
        latest.as_ref().ok_or_else(gone)?;
    }
    if let Some(folder) = &body.folder_id {
        let folder = Some(folder.as_str())
            .filter(|f| !f.is_empty())
            .map(|f| ArtifactFolderId::new(f.to_owned()));
        latest = app
            .db
            .move_artifact(&ctx, &id, folder.as_ref())
            .await
            .map_err(|e| failure(&e))?;
        latest.as_ref().ok_or_else(gone)?;
    }
    if let Some(pinned) = body.pinned {
        latest = app
            .db
            .pin_artifact(&ctx, &id, pinned)
            .await
            .map_err(|e| failure(&e))?;
        latest.as_ref().ok_or_else(gone)?;
    }
    let artifact = match latest {
        Some(artifact) => {
            announce_updated(&app, &ctx, &artifact).await;
            artifact
        }
        None => app
            .db
            .artifact(&ctx, ArtifactActor::Owner, &id)
            .await
            .map_err(|e| failure(&e))?
            .ok_or_else(gone)?,
    };
    Ok(Json(artifact_view(&artifact)))
}

/// `DELETE /v1/artifacts/{id}`.
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<StatusCode, Refusal> {
    let ctx = home(&app, &principal).await?;
    let id = ArtifactId::new(id);
    let artifact = app
        .db
        .artifact(&ctx, ArtifactActor::Owner, &id)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    let gone = app
        .db
        .delete_artifact(&ctx, &id)
        .await
        .map_err(|e| failure(&e))?;
    if !gone {
        return Err(not_found("artifact"));
    }
    announce_gone(&app, &ctx, &artifact).await;
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /v1/artifacts/{id}/versions`: every version, without content.
pub(crate) async fn versions(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ArtifactVersionsList>, Refusal> {
    let ctx = home(&app, &principal).await?;
    let items = app
        .db
        .artifact_versions(&ctx, ArtifactActor::Owner, &ArtifactId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    Ok(Json(ArtifactVersionsList {
        items: items.iter().map(version_info_view).collect(),
    }))
}

/// Announces the version a write made and answers with the artifact as it is now.
async fn written(
    app: &AppState,
    ctx: &TenantCtx,
    version: ArtifactVersion,
) -> Result<Json<ArtifactDetail>, Refusal> {
    let artifact = app
        .db
        .artifact(ctx, ArtifactActor::Owner, &version.artifact)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    announce_version(app.events.as_ref(), ctx, &artifact, &version).await;
    Ok(Json(ArtifactDetail {
        artifact: artifact_view(&artifact),
        version: version_view(&version),
    }))
}

/// `PUT /v1/artifacts/{id}/content`: the editor's save. A new version, or the rewrite of the
/// caller's own latest one when the `editKey` is the same (an autosave).
pub(crate) async fn save(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<SaveArtifactRequest>,
) -> Result<Json<ArtifactDetail>, Refusal> {
    let ctx = home(&app, &principal).await?;
    let version = app
        .db
        .save_artifact(
            &ctx,
            &ArtifactId::new(id),
            &body.content,
            body.edit_key.as_deref(),
        )
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    written(&app, &ctx, version).await
}

/// `POST /v1/artifacts/{id}/edits`: exact-text edits to the latest source, all or nothing.
pub(crate) async fn edit(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<EditArtifactRequest>,
) -> Result<Json<ArtifactDetail>, Refusal> {
    let ctx = home(&app, &principal).await?;
    if body.edits.len() > MAX_SOURCE_EDITS {
        return Err(invalid("too many edits at once"));
    }
    let edits: Vec<SourceEdit> = body
        .edits
        .into_iter()
        .map(|e| SourceEdit {
            find: e.find,
            replace: e.replace,
        })
        .collect();
    let version = app
        .db
        .edit_artifact(&ctx, ArtifactActor::Owner, &ArtifactId::new(id), &edits)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    written(&app, &ctx, version).await
}

/// `POST /v1/artifacts/{id}/duplicate`: a copy of the latest version, the caller's own.
pub(crate) async fn duplicate(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<(StatusCode, Json<ArtifactDetail>), Refusal> {
    let ctx = home(&app, &principal).await?;
    app.db
        .check_disk_quota(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    let (artifact, version) = app
        .db
        .duplicate_artifact(&ctx, &ArtifactId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    announce_created(&app, &ctx, &artifact).await;
    Ok((
        StatusCode::CREATED,
        Json(ArtifactDetail {
            artifact: artifact_view(&artifact),
            version: version_view(&version),
        }),
    ))
}

/// The most bytes the body of an artifact route may have: 2M characters of a deck at their
/// widest in UTF-8, with room for the JSON around them.
const MAX_ARTIFACT_BODY: usize = 9 * 1024 * 1024;

/// The artifacts' routes, with their folders, their sharing and the links that open them.
pub(crate) fn routes() -> Router<AppState> {
    let small = Router::new()
        .route("/v1/artifact-frame.html", routing::get(frame::page))
        .route(
            "/v1/artifact-folders",
            routing::get(folders::list).post(folders::create),
        )
        .route(
            "/v1/artifact-folders/{id}",
            routing::patch(folders::rename).delete(folders::delete),
        )
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY));
    // An artifact's source is up to 2M characters for a deck, which UTF-8 and JSON escaping can
    // multiply; the store holds the real ceiling per kind.
    let sources = Router::new()
        .route("/v1/artifacts", routing::get(list).post(create))
        .route(
            "/v1/artifacts/{id}",
            routing::get(get).patch(update).delete(delete),
        )
        .route("/v1/artifacts/{id}/versions", routing::get(versions))
        .route("/v1/artifacts/{id}/content", routing::put(save))
        .route("/v1/artifacts/{id}/edits", routing::post(edit))
        .route("/v1/artifacts/{id}/duplicate", routing::post(duplicate))
        .route(
            "/v1/artifacts/{id}/share",
            routing::get(share::get).put(share::set),
        )
        .route("/v1/artifacts/{id}/export", routing::get(export::export))
        .layer(DefaultBodyLimit::max(MAX_ARTIFACT_BODY));
    let router = small.merge(sources);
    #[cfg(feature = "public-artifacts")]
    let router = router
        .route("/v1/artifacts/{id}/password", routing::put(share::password))
        .route("/v1/artifacts/{id}/link", routing::post(share::rotate))
        .route("/v1/public/artifacts/{token}", routing::get(public::get))
        .route(
            "/v1/public/artifacts/{token}/unlock",
            routing::post(public::unlock),
        )
        .route(
            "/v1/public/artifacts/{token}/export",
            routing::get(export::export_public),
        );
    router
}
