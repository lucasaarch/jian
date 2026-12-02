//! An artifact's public link: whether it opens to anyone, its password, and a new link.
//!
//! The external link needs the gateway to be reachable from outside, so it is compiled only with
//! `public-artifacts`: the password and new-link routes, the link in the share view and the
//! `external` visibility are not there without it (the desktop app has no address to give).
//!
//! Whoever is signed in to the home reads how an artifact is shared, copies its link and changes
//! it. The token is in the answer of the share route and nowhere else: no event, list or log has it,
//! and neither has the password.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
#[cfg(feature = "public-artifacts")]
use jian_protocol::artifacts::SetArtifactPasswordRequest;
use jian_protocol::artifacts::{ArtifactShareView, ShareArtifactRequest};
#[cfg(feature = "public-artifacts")]
use jian_store::hash_artifact_password;
use jian_store::{Artifact, ArtifactActor, ArtifactId, ArtifactVisibility};

use crate::AppState;
use crate::artifact_events::{announce_updated, artifact_view};
use crate::auth::Principal;
use crate::http::{Refusal, not_found, refuse, tenant_ctx};
use crate::workspace::{acting, failure};

/// Where a link is opened on this gateway.
#[cfg(feature = "public-artifacts")]
pub(crate) fn link_path(token: &str) -> String {
    format!("/v1/public/artifacts/{token}")
}

/// The share view of `artifact`, with its link read back.
async fn share_view(
    app: &AppState,
    ctx: &jian_store::TenantCtx,
    actor: ArtifactActor<'_>,
    artifact: &Artifact,
) -> Result<Json<ArtifactShareView>, Refusal> {
    let share = app
        .db
        .artifact_share(ctx, actor, &artifact.id)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    #[cfg(feature = "public-artifacts")]
    let url = share.token.as_ref().map(|token| link_path(token.expose()));
    // No address to give: the field is there for the panel's types, and never has a link.
    #[cfg(not(feature = "public-artifacts"))]
    let url = None;
    Ok(Json(ArtifactShareView {
        artifact: artifact_view(artifact),
        visibility: share.visibility.as_str().to_owned(),
        url,
        has_password: share.has_password,
    }))
}

/// `GET /v1/artifacts/{id}/share`.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ArtifactShareView>, Refusal> {
    let account = acting(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let actor = ArtifactActor::Member(&account);
    let artifact = app
        .db
        .artifact(&ctx, actor, &ArtifactId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    share_view(&app, &ctx, actor, &artifact).await
}

/// `PUT /v1/artifacts/{id}/share`: opens the link to anyone (`external`) or closes it (`owner`).
pub(crate) async fn set(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<ShareArtifactRequest>,
) -> Result<Json<ArtifactShareView>, Refusal> {
    let account = acting(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let id = ArtifactId::new(id);
    let actor = ArtifactActor::Member(&account);
    let Some(level) = ArtifactVisibility::parse(&body.visibility) else {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "visibility is owner or external",
        ));
    };
    #[cfg(not(feature = "public-artifacts"))]
    {
        if level == ArtifactVisibility::External {
            return Err(refuse(
                StatusCode::BAD_REQUEST,
                "invalid_input",
                "this gateway has no public URL, so an artifact cannot be shared by external link",
            ));
        }
    }
    let artifact = app
        .db
        .set_artifact_visibility(&ctx, actor, &id, level)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    announce_updated(&app, &ctx, &artifact).await;
    share_view(&app, &ctx, actor, &artifact).await
}

/// `PUT /v1/artifacts/{id}/password`: sets, changes or (with `null`) removes the password of an
/// external link. It ends every pass already given.
#[cfg(feature = "public-artifacts")]
pub(crate) async fn password(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
    Json(body): Json<SetArtifactPasswordRequest>,
) -> Result<Json<ArtifactShareView>, Refusal> {
    let account = acting(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let actor = ArtifactActor::Member(&account);
    let hash = match &body.password {
        Some(password) => Some(
            hash_artifact_password(password)
                .await
                .map_err(|e| failure(&e))?,
        ),
        None => None,
    };
    let artifact = app
        .db
        .set_artifact_password(&ctx, actor, &ArtifactId::new(id), hash.as_deref())
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    announce_updated(&app, &ctx, &artifact).await;
    share_view(&app, &ctx, actor, &artifact).await
}

/// `POST /v1/artifacts/{id}/link`: a new link; the old one is a 404 from now on.
#[cfg(feature = "public-artifacts")]
pub(crate) async fn rotate(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<ArtifactShareView>, Refusal> {
    let account = acting(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let actor = ArtifactActor::Member(&account);
    let artifact = app
        .db
        .rotate_artifact_link(&ctx, actor, &ArtifactId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("artifact"))?;
    share_view(&app, &ctx, actor, &artifact).await
}
