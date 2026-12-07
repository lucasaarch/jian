//! Installing a plugin, the installed plugins, uninstalling one, and which of their skills each
//! bot has.

use std::collections::BTreeMap;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::{Json, response::IntoResponse};
use jian_plugin_formats::{Bundle, PluginSnapshot};
use jian_protocol::marketplaces::{
    AgentPluginSkillView, AgentPluginSkillsList, InstallPluginRequest, InstalledPluginDetail,
    InstalledPluginView, InstalledPluginsList, SetPluginSkillRequest,
};
use jian_store::{
    AgentId, ConnectorAccountId, NewPluginInstall, PluginInstall, PluginInstallId, PluginSkill,
    StoreError, StoredMarketplace, TenantCtx, plugin_fields_owner,
};

use super::servers::{self, Values};
use super::{catalog, cloud_session_token, verify_cloud_session, views};
use crate::AppState;
use crate::http::auth::Principal;
use crate::http::shared::{failure, seen_agent};
use crate::http::{Refusal, not_found, refuse, tenant_ctx};

/// The values a server's fields had, by server name: what an update keeps.
pub(super) type Kept = BTreeMap<String, BTreeMap<String, String>>;

/// Refuses a bundle other than the one the owner was shown.
pub(super) fn check_hash(bundle: &Bundle, expected: Option<&String>) -> Result<(), Refusal> {
    match expected {
        Some(hash) if *hash != bundle.hash => Err(refuse(
            StatusCode::CONFLICT,
            "changed",
            "the plugin changed since it was shown: look at it again",
        )),
        _ => Ok(()),
    }
}

/// A skill as a run reads it: the text of `SKILL.md` after its frontmatter, and its other files.
fn skill(skill: &jian_plugin_formats::Skill) -> PluginSkill {
    let markdown = skill.files.get("SKILL.md").cloned().unwrap_or_default();
    let (description, instructions) = match jian_skills::parse_skill(&markdown, Some(&skill.name)) {
        Ok((_, text)) => (text.description, text.instructions),
        // A skill without frontmatter is still the bot's to read, whole.
        Err(_) => (String::new(), markdown),
    };
    PluginSkill {
        name: skill.name.clone(),
        description,
        instructions,
        files: skill
            .files
            .iter()
            .filter(|(path, _)| *path != "SKILL.md")
            .map(|(path, text)| (path.clone(), text.clone()))
            .collect(),
    }
}

/// The install of `plugin` from `marketplace`, with the owner's values and those kept.
pub(super) fn new_install(
    marketplace: &StoredMarketplace,
    plugin: &PluginSnapshot,
    request: &InstallPluginRequest,
    kept: &Kept,
) -> Result<NewPluginInstall, Refusal> {
    let bundle = &plugin.bundle;
    if !bundle.installable() {
        return Err(refuse(
            StatusCode::UNPROCESSABLE_ENTITY,
            "not_installable",
            "this plugin brings nothing Jian can use: no skill and no remote MCP server",
        ));
    }
    let mut accounts = Vec::new();
    for server in &bundle.servers {
        let values = Values {
            given: request.values.get(&server.name),
            kept: kept.get(&server.name),
            choice: request.auth.get(&server.name).copied(),
        };
        let account = servers::account(&plugin.entry, server, &values)
            .map_err(|e| refuse(StatusCode::BAD_REQUEST, "invalid_input", &e.to_string()))?;
        accounts.push(account);
    }
    Ok(NewPluginInstall {
        name: plugin.entry.clone(),
        marketplace: Some(marketplace.id.clone()),
        marketplace_name: marketplace
            .name
            .clone()
            .unwrap_or_else(|| marketplace.repo.clone()),
        marketplace_repo: marketplace.repo.clone(),
        marketplace_ref: marketplace.reference.clone(),
        marketplace_commit: plugin.marketplace_commit.clone(),
        source_repo: plugin.source_repo.clone(),
        source_commit: plugin.source_commit.clone(),
        bundle_hash: bundle.hash.clone(),
        bundle: serde_json::to_value(bundle).map_err(|_| {
            refuse(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal",
                "something went wrong on this gateway",
            )
        })?,
        skills: bundle.skills.iter().map(skill).collect(),
        servers: accounts,
    })
}

/// The values the install's servers were given, from the vault.
pub(super) async fn kept_values(
    app: &AppState,
    ctx: &TenantCtx,
    install: &PluginInstall,
) -> Result<Kept, Refusal> {
    let mut kept = Kept::new();
    for server in &install.servers {
        let secret = app
            .db
            .vault()
            .read(ctx, &plugin_fields_owner(&server.account))
            .await
            .map_err(|e| failure(&e))?;
        if let Some(values) = secret.and_then(|s| serde_json::from_str(s.expose()).ok()) {
            kept.insert(server.server.clone(), values);
        }
    }
    Ok(kept)
}

/// Whether the account signs in with OAuth and has no login yet.
async fn needs_sign_in(
    app: &AppState,
    ctx: &TenantCtx,
    account: &ConnectorAccountId,
) -> Result<bool, StoreError> {
    let Some(found) = app.db.connector_account(ctx, account).await? else {
        return Ok(false);
    };
    if found.config.get("auth").and_then(|a| a.as_str()) != Some("oauth") {
        return Ok(false);
    }
    let secret = app.db.connector_account_secret(ctx, account).await?;
    let signed_in = secret
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s.expose()).ok())
        .is_some_and(|c| c["oauth"]["access_token"].is_string());
    Ok(!signed_in)
}

pub(super) async fn installed_view(
    app: &AppState,
    ctx: &TenantCtx,
    install: &PluginInstall,
) -> Result<InstalledPluginView, Refusal> {
    let mut waiting = Vec::new();
    for server in &install.servers {
        if needs_sign_in(app, ctx, &server.account)
            .await
            .map_err(|e| failure(&e))?
        {
            waiting.push(server.account.to_string());
        }
    }
    Ok(views::installed(install, &|account| {
        waiting.iter().any(|w| w == account)
    }))
}

pub(super) async fn install_of(
    app: &AppState,
    ctx: &TenantCtx,
    id: String,
) -> Result<PluginInstall, Refusal> {
    app.db
        .plugin_install(ctx, &PluginInstallId::new(id))
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("plugin"))
}

/// `POST /v1/plugin-marketplaces/{id}/plugins/{name}/install`: installs the plugin as the
/// marketplace's last read has it. A server that signs in with OAuth is then signed in to with the
/// `mcp` plugin's connect and the server's account (`needsSignIn`).
pub(crate) async fn install(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Path((id, name)): Path<(String, String)>,
    Json(body): Json<InstallPluginRequest>,
) -> Result<impl IntoResponse, Refusal> {
    let session = cloud_session_token(&principal, &headers)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let marketplace = catalog::marketplace(&app, &ctx, id).await?;
    let plugin = catalog::fetch(&app, &marketplace, &name, &session).await?;
    check_hash(&plugin.bundle, body.expected_hash.as_ref())?;
    let new = new_install(&marketplace, &plugin, &body, &Kept::new())?;
    let installed = app
        .db
        .install_plugin(&ctx, &new)
        .await
        .map_err(|e| failure(&e))?;
    app.db
        .set_plugin_latest(
            &ctx,
            &installed.id,
            &plugin.marketplace_commit,
            &plugin.bundle.hash,
        )
        .await
        .map_err(|e| failure(&e))?;
    let installed = install_of(&app, &ctx, installed.id.to_string()).await?;
    Ok((
        StatusCode::CREATED,
        Json(installed_view(&app, &ctx, &installed).await?),
    ))
}

/// `GET /v1/plugin-installs`.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
) -> Result<Json<InstalledPluginsList>, Refusal> {
    verify_cloud_session(&app, &principal, &headers).await?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let installs = app
        .db
        .plugin_installs(&ctx)
        .await
        .map_err(|e| failure(&e))?;
    let mut items = Vec::with_capacity(installs.len());
    for install in &installs {
        items.push(installed_view(&app, &ctx, install).await?);
    }
    Ok(Json(InstalledPluginsList { items }))
}

/// `GET /v1/plugin-installs/{id}`: the install and the bundle as it was installed.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<InstalledPluginDetail>, Refusal> {
    verify_cloud_session(&app, &principal, &headers).await?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let install = install_of(&app, &ctx, id).await?;
    let bundle = views::stored_bundle(&install).ok_or_else(|| {
        refuse(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "this plugin's bundle cannot be read",
        )
    })?;
    Ok(Json(InstalledPluginDetail {
        plugin: installed_view(&app, &ctx, &install).await?,
        bundle: views::bundle(&bundle),
    }))
}

/// `DELETE /v1/plugin-installs/{id}`: the plugin's skills, the bots' choices about them, its
/// servers' accounts and their secrets go, in one transaction.
pub(crate) async fn uninstall(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, Refusal> {
    verify_cloud_session(&app, &principal, &headers).await?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let gone = app
        .db
        .uninstall_plugin(&ctx, &PluginInstallId::new(id))
        .await
        .map_err(|e| failure(&e))?;
    if gone {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(not_found("plugin"))
    }
}

async fn agent_skills(
    app: &AppState,
    ctx: &TenantCtx,
    agent: &AgentId,
) -> Result<Vec<AgentPluginSkillView>, Refusal> {
    let skills = app
        .db
        .agent_plugin_skills(ctx, agent)
        .await
        .map_err(|e| failure(&e))?;
    Ok(skills
        .into_iter()
        .map(|s| AgentPluginSkillView {
            install_id: s.install.to_string(),
            name: format!("{}:{}", s.plugin, s.skill.name),
            plugin: s.plugin,
            skill: s.skill.name,
            description: s.skill.description,
            enabled: s.enabled,
        })
        .collect())
}

/// `GET /v1/agents/{id}/plugin-skills`.
pub(crate) async fn agent_list(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<AgentPluginSkillsList>, Refusal> {
    verify_cloud_session(&app, &principal, &headers).await?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    Ok(Json(AgentPluginSkillsList {
        items: agent_skills(&app, &ctx, &agent).await?,
    }))
}

/// `PUT /v1/agents/{id}/plugin-skills/{install}/{skill}`: on or off for this bot.
pub(crate) async fn agent_set(
    State(app): State<AppState>,
    principal: Principal,
    headers: HeaderMap,
    Path((id, install, skill)): Path<(String, String, String)>,
    Json(body): Json<SetPluginSkillRequest>,
) -> Result<Json<AgentPluginSkillView>, Refusal> {
    verify_cloud_session(&app, &principal, &headers).await?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    let install = PluginInstallId::new(install);
    let set = app
        .db
        .set_agent_plugin_skill(&ctx, &agent, &install, &skill, body.enabled)
        .await
        .map_err(|e| failure(&e))?;
    if !set {
        return Err(not_found("skill"));
    }
    agent_skills(&app, &ctx, &agent)
        .await?
        .into_iter()
        .find(|s| s.install_id == install.as_str() && s.skill == skill)
        .map(Json)
        .ok_or_else(|| not_found("skill"))
}
