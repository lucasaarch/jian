//! The workspace catalog shows the skills in each installed plugin's pinned package.

use axum::Json;
use axum::extract::{Path, State};
use jian_protocol::skills::{PluginSkillDetail, PluginSkillSummary};
use jian_store::{Database, PluginInstallId, PluginSkillEntry, TenantCtx};

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::shared::failure;
use crate::http::{Refusal, not_found, require_owner, tenant_ctx};

fn summary(entry: PluginSkillEntry) -> PluginSkillSummary {
    PluginSkillSummary {
        install_id: entry.install.to_string(),
        plugin: entry.plugin,
        name: entry.name,
        description: entry.description,
    }
}

pub(super) async fn catalog(
    db: &Database,
    ctx: &TenantCtx,
) -> Result<Option<Vec<PluginSkillSummary>>, Refusal> {
    let skills: Vec<_> = db
        .workspace_plugin_skills(ctx)
        .await
        .map_err(|error| failure(&error))?
        .into_iter()
        .map(summary)
        .collect();
    Ok((!skills.is_empty()).then_some(skills))
}

pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path((install_id, name)): Path<(String, String)>,
) -> Result<Json<PluginSkillDetail>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (entry, instructions) = app
        .db
        .workspace_plugin_skill(&ctx, &PluginInstallId::new(install_id), &name)
        .await
        .map_err(|error| failure(&error))?
        .ok_or_else(|| not_found("plugin skill"))?;
    Ok(Json(PluginSkillDetail {
        summary: summary(entry),
        instructions,
    }))
}
