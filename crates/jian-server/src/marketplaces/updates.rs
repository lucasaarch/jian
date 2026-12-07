//! Updating an installed plugin to the version its marketplace now points to: what would change,
//! then the change itself, in place by server name.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use jian_plugin_formats::{API_KEY_FIELD, Bundle, PluginSnapshot};
use jian_protocol::marketplaces::{
    AskedFieldView, InstallPluginRequest, InstalledPluginView, PluginUpdatePreview,
};
use jian_store::{PluginInstall, StoredMarketplace, TenantCtx};

use super::installs::{self, Kept};
use super::servers::{Values, uses_oauth};
use super::{catalog, cloud_session_token, views};
use crate::AppState;
use crate::http::auth::Principal;
use crate::http::shared::failure;
use crate::http::{Refusal, refuse, tenant_ctx};

/// The install, its marketplace, and the version that marketplace's last read points to.
async fn latest(
    app: &AppState,
    ctx: &TenantCtx,
    id: String,
    session: &str,
) -> Result<(PluginInstall, StoredMarketplace, PluginSnapshot), Refusal> {
    let install = installs::install_of(app, ctx, id).await?;
    let Some(marketplace) = &install.marketplace else {
        return Err(refuse(
            StatusCode::CONFLICT,
            "no_marketplace",
            "the marketplace this plugin came from was removed, so it cannot be updated",
        ));
    };
    let marketplace = catalog::marketplace(app, ctx, marketplace.to_string()).await?;
    let plugin = catalog::fetch(app, &marketplace, &install.name, session).await?;
    app.db
        .set_plugin_latest(
            ctx,
            &install.id,
            &plugin.marketplace_commit,
            &plugin.bundle.hash,
        )
        .await
        .map_err(|e| failure(&e))?;
    Ok((install, marketplace, plugin))
}

/// Names in `new` and not in `old`.
fn added(new: &[String], old: &[String]) -> Vec<String> {
    new.iter()
        .filter(|n| !old.contains(n))
        .cloned()
        .collect::<Vec<_>>()
}

fn diff(
    view: InstalledPluginView,
    old: Option<&Bundle>,
    plugin: PluginSnapshot,
    kept: &Kept,
) -> PluginUpdatePreview {
    let new = &plugin.bundle;
    let names = |b: Option<&Bundle>, skills: bool| -> Vec<String> {
        b.map(|b| {
            if skills {
                b.skills.iter().map(|s| s.name.clone()).collect()
            } else {
                b.servers.iter().map(|s| s.name.clone()).collect()
            }
        })
        .unwrap_or_default()
    };
    let (old_skills, new_skills) = (names(old, true), names(Some(new), true));
    let (old_servers, new_servers) = (names(old, false), names(Some(new), false));
    let skills_changed = new
        .skills
        .iter()
        .filter(|s| {
            old.and_then(|o| o.skills.iter().find(|x| x.name == s.name))
                .is_some_and(|x| x.files != s.files)
        })
        .map(|s| s.name.clone())
        .collect();
    let servers_changed = new
        .servers
        .iter()
        .filter(|s| {
            old.and_then(|o| o.servers.iter().find(|x| x.name == s.name))
                .is_some_and(|x| x != *s)
        })
        .map(|s| s.name.clone())
        .collect();
    let mut fields_asked = Vec::new();
    for server in &new.servers {
        let values = Values {
            given: None,
            kept: kept.get(&server.name),
            choice: None,
        };
        let oauth = uses_oauth(server, &values);
        for field in &server.fields {
            let has = values.kept.is_some_and(|k| k.contains_key(&field.key));
            if !has && field.default.is_none() && !(oauth && field.key == API_KEY_FIELD) {
                fields_asked.push(AskedFieldView {
                    server: server.name.clone(),
                    field: views::field(field),
                });
            }
        }
    }
    PluginUpdatePreview {
        plugin: view,
        bundle: views::bundle(new),
        unchanged: old.is_some_and(|o| o.hash == new.hash),
        skills_added: added(&new_skills, &old_skills),
        skills_removed: added(&old_skills, &new_skills),
        skills_changed,
        servers_added: added(&new_servers, &old_servers),
        servers_removed: added(&old_servers, &new_servers),
        servers_changed,
        fields_asked,
        marketplace_commit: plugin.marketplace_commit,
        source_repo: plugin.source_repo,
        source_commit: plugin.source_commit,
    }
}

/// `GET /v1/plugin-installs/{id}/update`: what updating would add, remove and change, and the
/// fields it would ask for.
pub(crate) async fn preview(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<PluginUpdatePreview>, Refusal> {
    let session = cloud_session_token(&principal, &headers)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (install, _, plugin) = latest(&app, &ctx, id, &session).await?;
    let kept = installs::kept_values(&app, &ctx, &install).await?;
    let old = views::stored_bundle(&install);
    // Read again: `latest` has just noted the hash the marketplace points to.
    let install = installs::install_of(&app, &ctx, install.id.to_string()).await?;
    let view = installs::installed_view(&app, &ctx, &install).await?;
    Ok(Json(diff(view, old.as_ref(), plugin, &kept)))
}

/// `POST /v1/plugin-installs/{id}/update`: updates in place. A server that stays keeps its account
/// (the bots' choices about it) and the values it had, unless new ones are given; a server that
/// went loses its account, secrets and choices; a skill that went loses the choices about it.
pub(crate) async fn apply(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<InstallPluginRequest>,
) -> Result<Json<InstalledPluginView>, Refusal> {
    let session = cloud_session_token(&principal, &headers)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (install, marketplace, plugin) = latest(&app, &ctx, id, &session).await?;
    installs::check_hash(&plugin.bundle, body.expected_hash.as_ref())?;
    let kept = installs::kept_values(&app, &ctx, &install).await?;
    let new =
        installs::prepare_install(&app, &session, &marketplace, &plugin, &body, &kept).await?;
    let updated = app
        .db
        .update_plugin(&ctx, &install.id, &new)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| crate::http::not_found("plugin"))?;
    installs::prepare_on_desktop(&app, &ctx, &updated, &new, &body);
    Ok(Json(installs::installed_view(&app, &ctx, &updated).await?))
}
