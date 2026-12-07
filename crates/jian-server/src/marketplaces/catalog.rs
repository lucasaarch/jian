//! The marketplaces the owner added, read through the Cloud, and a plugin of one before it is
//! installed.

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::{Json, response::IntoResponse};
use jian_plugin_formats::{PluginSnapshot, parse_repo};
use jian_protocol::marketplaces::{
    AddMarketplaceRequest, MarketplaceView, MarketplacesList, PluginPreview,
};
use jian_store::{MarketplaceId, MarketplaceRead, StoredMarketplace, TenantCtx};

use super::cloud::Cloud;
use super::{cloud_refusal, cloud_session_token, verify_cloud_session, views};
use crate::AppState;
use crate::http::auth::Principal;
use crate::http::shared::failure;
use crate::http::{Refusal, not_found, refuse, tenant_ctx};

/// Reads `stored` through the Cloud and keeps what came back, or why nothing did. An install from
/// it learns the hash its entry now has, which is how an update shows up.
pub(super) async fn read(
    app: &AppState,
    ctx: &TenantCtx,
    stored: &StoredMarketplace,
    session: &str,
) -> Result<StoredMarketplace, Refusal> {
    let cloud = Cloud(&app.settings.cloud);
    let outcome = cloud
        .marketplace(session, &stored.repo, stored.reference.as_deref())
        .await;
    let record = match &outcome {
        Ok(snapshot) => MarketplaceRead::Read {
            name: snapshot.marketplace.name.clone(),
            display_name: snapshot.marketplace.display_name.clone(),
            commit: snapshot.commit.clone(),
            snapshot: serde_json::to_value(snapshot).map_err(|_| {
                refuse(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal",
                    "something went wrong on this gateway",
                )
            })?,
        },
        Err(why) => MarketplaceRead::Failed(why.to_string()),
    };
    let kept = app
        .db
        .record_marketplace_read(ctx, &stored.id, &record)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("marketplace"))?;
    let snapshot = outcome.map_err(|why| cloud_refusal(&why))?;

    let installs = app.db.plugin_installs(ctx).await.map_err(|e| failure(&e))?;
    let listed = |name: &str| snapshot.marketplace.entries.iter().any(|e| e.name == name);
    for install in installs.iter().filter(|i| {
        i.marketplace.as_ref() == Some(&stored.id)
            && i.latest_commit.as_deref() != Some(snapshot.commit.as_str())
            && listed(&i.name)
    }) {
        // One plugin the Cloud cannot read now does not fail the marketplace's read.
        match cloud
            .plugin(session, &snapshot.repo, &snapshot.commit, &install.name)
            .await
        {
            Ok(plugin) => {
                app.db
                    .set_plugin_latest(ctx, &install.id, &snapshot.commit, &plugin.bundle.hash)
                    .await
                    .map_err(|e| failure(&e))?;
            }
            Err(why) => tracing::info!(plugin = %install.name, "no update read: {why}"),
        }
    }
    Ok(kept)
}

async fn view(
    app: &AppState,
    ctx: &TenantCtx,
    stored: &StoredMarketplace,
) -> Result<MarketplaceView, Refusal> {
    let installs = app.db.plugin_installs(ctx).await.map_err(|e| failure(&e))?;
    Ok(views::marketplace(stored, &installs))
}

/// `GET /v1/plugin-marketplaces`. A marketplace never read yet (the two a home starts with) is
/// read here once, when this gateway can.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
) -> Result<Json<MarketplacesList>, Refusal> {
    let session = verify_cloud_session(&app, &principal, &headers).await?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let available = true;
    let mut all = app
        .db
        .plugin_marketplaces(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    if available {
        for stored in all.iter_mut().filter(|m| m.fetched_at.is_none()) {
            // A failure is kept on the marketplace and shown there.
            if read(&app, &ctx, stored, &session).await.is_err() {
                tracing::info!(repo = %stored.repo, "a marketplace could not be read");
            }
            if let Some(again) = app
                .db
                .plugin_marketplace(&ctx, &stored.id)
                .await
                .map_err(|e| failure(&e))?
            {
                *stored = again;
            }
        }
    }
    let installs = app
        .db
        .plugin_installs(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    Ok(Json(MarketplacesList {
        available,
        items: all
            .iter()
            .map(|m| views::marketplace(m, &installs))
            .collect(),
    }))
}

/// `POST /v1/plugin-marketplaces`: adds a repository and reads it. A repository the Cloud cannot
/// read is not kept.
pub(crate) async fn add(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Json(body): Json<AddMarketplaceRequest>,
) -> Result<impl IntoResponse, Refusal> {
    let session = cloud_session_token(&principal, &headers)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (repo, reference) = parse_repo(&body.repo)
        .map_err(|e| refuse(StatusCode::BAD_REQUEST, "invalid_input", &e.to_string()))?;
    let added = app
        .db
        .add_plugin_marketplace(&ctx, &repo, reference.as_deref())
        .await
        .map_err(|e| failure(&e))?;
    match read(&app, &ctx, &added, &session).await {
        Ok(stored) => Ok((StatusCode::CREATED, Json(view(&app, &ctx, &stored).await?))),
        Err(refusal) => {
            app.db
                .remove_plugin_marketplace(&ctx, &added.id)
                .await
                .map_err(|e| failure(&e))?;
            Err(refusal)
        }
    }
}

pub(super) async fn marketplace(
    app: &AppState,
    ctx: &TenantCtx,
    id: String,
) -> Result<StoredMarketplace, Refusal> {
    app.db
        .plugin_marketplace(ctx, &MarketplaceId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("marketplace"))
}

/// `POST /v1/plugin-marketplaces/{id}/refresh`: reads it again at the head of its ref.
pub(crate) async fn refresh(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<MarketplaceView>, Refusal> {
    let session = cloud_session_token(&principal, &headers)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let stored = marketplace(&app, &ctx, id).await?;
    let stored = read(&app, &ctx, &stored, &session).await?;
    Ok(Json(view(&app, &ctx, &stored).await?))
}

/// `DELETE /v1/plugin-marketplaces/{id}`. The plugins installed from it stay, and keep working;
/// they can no longer be updated.
pub(crate) async fn remove(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, Refusal> {
    verify_cloud_session(&app, &principal, &headers).await?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let removed = app
        .db
        .remove_plugin_marketplace(&ctx, &MarketplaceId::new(id))
        .await
        .map_err(|e| failure(&e))?;
    if removed {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(not_found("marketplace"))
    }
}

/// The plugin `name` of the marketplace `stored` at its last read, from the Cloud, validated.
pub(super) async fn fetch(
    app: &AppState,
    stored: &StoredMarketplace,
    name: &str,
    session: &str,
) -> Result<PluginSnapshot, Refusal> {
    let (Some(commit), Some(snapshot)) = (&stored.last_commit, views::snapshot(stored)) else {
        return Err(refuse(
            StatusCode::CONFLICT,
            "not_read",
            "this marketplace has not been read yet: refresh it first",
        ));
    };
    if !snapshot.marketplace.entries.iter().any(|e| e.name == name) {
        return Err(not_found("plugin"));
    }
    Cloud(&app.settings.cloud)
        .plugin(session, &stored.repo, commit, name)
        .await
        .map_err(|why| cloud_refusal(&why))
}

/// `GET /v1/plugin-marketplaces/{id}/plugins/{name}`: everything the plugin would bring, before
/// it is installed.
pub(crate) async fn preview(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Path((id, name)): Path<(String, String)>,
) -> Result<Json<PluginPreview>, Refusal> {
    let session = cloud_session_token(&principal, &headers)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let stored = marketplace(&app, &ctx, id).await?;
    let plugin = fetch(&app, &stored, &name, &session).await?;
    let installs = app
        .db
        .plugin_installs(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    let install_id = installs
        .iter()
        .find(|i| i.name == name)
        .map(|i| i.id.to_string());
    Ok(Json(PluginPreview {
        marketplace_id: stored.id.to_string(),
        entry: plugin.entry,
        marketplace_commit: plugin.marketplace_commit,
        source_repo: plugin.source_repo,
        source_commit: plugin.source_commit,
        bundle: views::bundle(&plugin.bundle),
        install_id,
    }))
}
