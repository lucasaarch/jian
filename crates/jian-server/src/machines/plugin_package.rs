//! A worker fetches a pinned package without the owner's Cloud session.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use jian_store::{PluginInstallId, Subject};

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::shared::failure;
use crate::http::{Refusal, not_found, refuse, tenant_ctx};

pub(super) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path((install, commit)): Path<(String, String)>,
) -> Result<impl IntoResponse, Refusal> {
    if !matches!(principal.subject, Subject::Machine(_)) {
        return Err(refuse(
            StatusCode::FORBIDDEN,
            "machine_required",
            "a machine token is required",
        ));
    }
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let stored = app
        .db
        .installed_plugin_package(&ctx, &PluginInstallId::new(install), &commit)
        .await
        .map_err(|why| failure(&why))?;
    let package = stored
        .and_then(|mut stored| stored.as_object_mut()?.remove("package"))
        .ok_or_else(|| not_found("plugin package"))?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(package)))
}
