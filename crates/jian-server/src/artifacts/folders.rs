//! Folders of artifacts: `/v1/artifact-folders*`. Flat and the home's; the owner renames and
//! deletes one, and deleting leaves its artifacts unfiled.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_protocol::artifacts::{ArtifactFolderRequest, ArtifactFolderView, ArtifactFoldersList};
use jian_store::ArtifactFolderId;

use crate::AppState;
use crate::artifacts::events::folder_view;
use crate::http::auth::Principal;
use crate::http::records::failure;
use crate::http::{Refusal, not_found, require_owner, tenant_ctx};

/// `GET /v1/artifact-folders`.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
) -> Result<Json<ArtifactFoldersList>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let folders = app
        .db
        .list_artifact_folders(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(ArtifactFoldersList {
        items: folders.iter().map(folder_view).collect(),
    }))
}

/// `POST /v1/artifact-folders`: the owner.
pub(crate) async fn create(
    State(app): State<AppState>,
    principal: Principal,
    Json(body): Json<ArtifactFolderRequest>,
) -> Result<(StatusCode, Json<ArtifactFolderView>), Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let folder = app
        .db
        .create_artifact_folder(&ctx, &body.name)
        .await
        .map_err(|e| failure(&e))?;
    Ok((StatusCode::CREATED, Json(folder_view(&folder))))
}

/// `PATCH /v1/artifact-folders/{id}`: the owner.
pub(crate) async fn rename(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<ArtifactFolderRequest>,
) -> Result<Json<ArtifactFolderView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    app.db
        .rename_artifact_folder(&ctx, &ArtifactFolderId::new(id), &body.name)
        .await
        .map_err(|e| failure(&e))?
        .map(|f| Json(folder_view(&f)))
        .ok_or_else(|| not_found("folder"))
}

/// `DELETE /v1/artifact-folders/{id}`: the owner. The artifacts in it stay.
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<StatusCode, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let gone = app
        .db
        .delete_artifact_folder(&ctx, &ArtifactFolderId::new(id))
        .await
        .map_err(|e| failure(&e))?;
    if gone {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(not_found("folder"))
    }
}
