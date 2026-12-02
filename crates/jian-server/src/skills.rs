//! The skill library: `/v1/skills*`, and which skills an agent uses: `/v1/agents/{id}/skills*`.
//!
//! Whoever is signed in to the home sees and changes the whole library, built-in skills first; a
//! built-in skill is read-only. What an agent uses is the home's choice too. A skill is named in a path by its name, which is unique.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use jian_protocol::client::{DeltaPayload, Topic};
use jian_protocol::skills::{
    AgentSkillView, AgentSkillsList, ImportSkillRequest, SetAgentSkillRequest, SkillGone,
    SkillOriginView, SkillSummary, SkillVersionView, SkillVersions, SkillView, SkillsList,
    SwitchSkillRequest, WriteSkillRequest,
};
use jian_skills::{GitAccess, GitSource, RunSkill, SkillError, fetch, parse_skill};
use jian_store::{AgentId, MAX_LIBRARY_SKILLS, Skill, SkillDraft, SkillSource, TenantCtx};

use crate::AppState;
use crate::auth::Principal;
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};
use crate::workspace::{failure, seen_agent};

/// A skill's text refused, or its source unreachable, as the caller should be told.
fn skill_failure(error: &SkillError) -> Refusal {
    let message = error.to_string();
    match error {
        SkillError::NoFrontmatter
        | SkillError::NoName
        | SkillError::BadName
        | SkillError::NoDescription
        | SkillError::Text(_)
        | SkillError::BadSource(_)
        | SkillError::NotText => refuse(StatusCode::BAD_REQUEST, "invalid_input", &message),
        SkillError::BuiltinName(_) => refuse(StatusCode::CONFLICT, "name_taken", &message),
        SkillError::NotFound => refuse(StatusCode::NOT_FOUND, "source_not_found", &message),
        SkillError::TooLarge(_) => {
            refuse(StatusCode::PAYLOAD_TOO_LARGE, "file_too_large", &message)
        }
        SkillError::Unreachable(_) => {
            refuse(StatusCode::BAD_GATEWAY, "source_unreachable", &message)
        }
        SkillError::DuplicateBuiltin(_) => refuse(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "something went wrong on this gateway",
        ),
    }
}

fn read_only() -> Refusal {
    refuse(
        StatusCode::CONFLICT,
        "builtin_skill",
        "a built-in skill ships with Jian and cannot be changed or deleted",
    )
}

fn origin(source: &SkillSource) -> SkillOriginView {
    match source {
        SkillSource::User => SkillOriginView::User,
        SkillSource::Git {
            url,
            path,
            reference,
        } => SkillOriginView::Git {
            url: url.clone(),
            path: path.clone(),
            reference: reference.clone(),
        },
    }
}

fn builtin_summary(skill: &RunSkill, off: &[String]) -> SkillSummary {
    SkillSummary {
        name: skill.name.clone(),
        description: skill.description.clone(),
        origin: SkillOriginView::Builtin,
        version: 0,
        requires_tools: skill.requires_tools.clone(),
        available: !off.contains(&skill.name),
        updated_at: None,
    }
}

fn summary(skill: &Skill, off: &[String]) -> SkillSummary {
    SkillSummary {
        name: skill.name.clone(),
        description: skill.text.description.clone(),
        origin: origin(&skill.source),
        version: skill.version,
        requires_tools: skill.text.requires_tools.clone(),
        available: !off.contains(&skill.name),
        updated_at: Some(skill.updated_at.clone()),
    }
}

fn view(skill: &Skill, off: &[String]) -> SkillView {
    SkillView {
        summary: summary(skill, off),
        instructions: skill.text.instructions.clone(),
        license: skill.text.license.clone(),
        created_at: Some(skill.created_at.clone()),
    }
}

fn builtin_view(skill: &RunSkill, off: &[String]) -> SkillView {
    SkillView {
        summary: builtin_summary(skill, off),
        instructions: skill.instructions.clone(),
        license: skill.license.clone(),
        created_at: None,
    }
}

/// `skill.updated` to the home's clients.
async fn announce(app: &AppState, ctx: &TenantCtx, skill: SkillSummary) {
    app.events
        .publish(ctx.id(), Topic::Skills, DeltaPayload::SkillUpdated(skill))
        .await;
}

/// What a write answers with, once it is told to the home's clients.
async fn written(app: &AppState, ctx: &TenantCtx, skill: &Skill) -> Result<SkillView, Refusal> {
    let view = view(skill, &off(app, ctx).await?);
    announce(app, ctx, view.summary.clone()).await;
    Ok(view)
}

/// The names switched off in the workspace.
async fn off(app: &AppState, ctx: &TenantCtx) -> Result<Vec<String>, Refusal> {
    app.db.skills_off(ctx).await.map_err(|e| failure(&e))
}

async fn found(app: &AppState, ctx: &TenantCtx, name: &str) -> Result<Skill, Refusal> {
    app.db
        .skill(ctx, name)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("skill"))
}

/// `GET /v1/skills`.
pub(crate) async fn list(
    State(app): State<AppState>,
    principal: Principal,
) -> Result<Json<SkillsList>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let library = app.db.list_skills(&ctx).await.map_err(|e| failure(&e))?;
    let off = off(&app, &ctx).await?;
    let items = app
        .catalog
        .builtins()
        .iter()
        .map(|s| builtin_summary(s, &off))
        .chain(library.iter().map(|s| summary(s, &off)))
        .collect();
    Ok(Json(SkillsList {
        items,
        limit: u32::try_from(MAX_LIBRARY_SKILLS).unwrap_or(u32::MAX),
    }))
}

/// `GET /v1/skills/{name}`.
pub(crate) async fn get(
    State(app): State<AppState>,
    principal: Principal,
    Path(name): Path<String>,
) -> Result<Json<SkillView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let off = off(&app, &ctx).await?;
    if let Some(builtin) = app.catalog.builtins().iter().find(|s| s.name == name) {
        return Ok(Json(builtin_view(builtin, &off)));
    }
    Ok(Json(view(&found(&app, &ctx, &name).await?, &off)))
}

/// `POST /v1/skills`: adds a skill from its `SKILL.md`.
pub(crate) async fn create(
    State(app): State<AppState>,
    principal: Principal,
    Json(body): Json<WriteSkillRequest>,
) -> Result<(StatusCode, Json<SkillView>), Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let (name, text) = parse_skill(&body.markdown, None).map_err(|e| skill_failure(&e))?;
    app.catalog
        .check_name(&name)
        .map_err(|e| skill_failure(&e))?;
    let skill = app
        .db
        .create_skill(
            &ctx,
            &SkillDraft {
                name,
                text,
                source: SkillSource::User,
            },
        )
        .await
        .map_err(|e| failure(&e))?;
    let view = written(&app, &ctx, &skill).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

/// `PUT /v1/skills/{name}`: replaces what it says, as a new version.
pub(crate) async fn put(
    State(app): State<AppState>,
    principal: Principal,
    Path(name): Path<String>,
    Json(body): Json<WriteSkillRequest>,
) -> Result<Json<SkillView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    if app.catalog.is_builtin(&name) {
        return Err(read_only());
    }
    let (said, text) = parse_skill(&body.markdown, Some(&name)).map_err(|e| skill_failure(&e))?;
    if said != name {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "a skill's name cannot change: the name in the file is not the one in the path",
        ));
    }
    let skill = app
        .db
        .update_skill(&ctx, &name, &text, None, body.expected_version)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("skill"))?;
    Ok(Json(written(&app, &ctx, &skill).await?))
}

/// `PATCH /v1/skills/{name}`: on in the workspace, or off for every agent.
pub(crate) async fn switch(
    State(app): State<AppState>,
    principal: Principal,
    Path(name): Path<String>,
    Json(body): Json<SwitchSkillRequest>,
) -> Result<Json<SkillSummary>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let builtin = app.catalog.builtins().iter().find(|s| s.name == name);
    if !app
        .db
        .switch_skill(&ctx, &name, builtin.is_some(), body.available)
        .await
        .map_err(|e| failure(&e))?
    {
        return Err(not_found("skill"));
    }
    let off = off(&app, &ctx).await?;
    let skill = match builtin {
        Some(builtin) => builtin_summary(builtin, &off),
        None => summary(&found(&app, &ctx, &name).await?, &off),
    };
    announce(&app, &ctx, skill.clone()).await;
    Ok(Json(skill))
}

/// `DELETE /v1/skills/{name}`.
pub(crate) async fn delete(
    State(app): State<AppState>,
    principal: Principal,
    Path(name): Path<String>,
) -> Result<StatusCode, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    if app.catalog.is_builtin(&name) {
        return Err(read_only());
    }
    if !app
        .db
        .delete_skill(&ctx, &name)
        .await
        .map_err(|e| failure(&e))?
    {
        return Err(not_found("skill"));
    }
    app.events
        .publish(
            ctx.id(),
            Topic::Skills,
            DeltaPayload::SkillDeleted(SkillGone { name }),
        )
        .await;
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /v1/skills/{name}/versions`.
pub(crate) async fn versions(
    State(app): State<AppState>,
    principal: Principal,
    Path(name): Path<String>,
) -> Result<Json<SkillVersions>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let versions = app
        .db
        .skill_versions(&ctx, &name)
        .await
        .map_err(|e| failure(&e))?
        .ok_or_else(|| not_found("skill"))?;
    Ok(Json(SkillVersions {
        items: versions
            .into_iter()
            .map(|v| SkillVersionView {
                version: v.version,
                description: v.text.description,
                instructions: v.text.instructions,
                authored_at: v.authored_at,
            })
            .collect(),
    }))
}

/// The name a `SKILL.md` without one takes: the last part of its path, else the repository's.
fn folder_name(url: &str, path: Option<&str>) -> String {
    let last = path
        .map(|p| p.trim_matches('/'))
        .and_then(|p| p.rsplit('/').next())
        .map(|p| p.strip_suffix(".md").unwrap_or(p))
        .filter(|p| !p.is_empty() && !p.eq_ignore_ascii_case("skill"))
        .unwrap_or_else(|| {
            let repo = url.trim_end_matches('/');
            let repo = repo.rsplit('/').next().unwrap_or(repo);
            repo.strip_suffix(".git").unwrap_or(repo)
        });
    last.to_ascii_lowercase()
}

/// `POST /v1/skills/import`: a `SKILL.md` from a git repository. Importing the same
/// repository and path again brings the new text in as a new version.
pub(crate) async fn import(
    State(app): State<AppState>,
    principal: Principal,
    Json(body): Json<ImportSkillRequest>,
) -> Result<(StatusCode, Json<SkillView>), Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let requested = GitSource {
        url: body.source.url.clone(),
        path: body.source.path.clone().unwrap_or_default(),
        reference: body.source.reference.clone(),
    };
    let access = GitAccess {
        allow_internal: app.settings.skills_allow_internal,
        work_dir: app.settings.skills_work_dir.clone(),
        git_config: app.settings.skills_git_config.clone(),
    };
    let fetched = fetch(&requested, &access)
        .await
        .map_err(|e| skill_failure(&e))?;
    let (source, markdown) = (fetched.source, fetched.markdown);
    let fallback = folder_name(&body.source.url, body.source.path.as_deref());
    let (name, text) = parse_skill(&markdown, Some(&fallback)).map_err(|e| skill_failure(&e))?;
    app.catalog
        .check_name(&name)
        .map_err(|e| skill_failure(&e))?;
    let held = app.db.skill(&ctx, &name).await.map_err(|e| failure(&e))?;
    let (status, skill) = match held {
        None => {
            let skill = app
                .db
                .create_skill(&ctx, &SkillDraft { name, text, source })
                .await
                .map_err(|e| failure(&e))?;
            (StatusCode::CREATED, skill)
        }
        Some(held) if same_place(&held.source, &source) => {
            let skill = app
                .db
                .update_skill(&ctx, &name, &text, Some(&source), None)
                .await
                .map_err(|e| failure(&e))?
                .ok_or_else(|| not_found("skill"))?;
            (StatusCode::OK, skill)
        }
        Some(_) => {
            return Err(refuse(
                StatusCode::CONFLICT,
                "name_taken",
                "the library has another skill with that name",
            ));
        }
    };
    Ok((status, Json(written(&app, &ctx, &skill).await?)))
}

/// Whether two sources are the same repository and path (the ref may differ).
fn same_place(held: &SkillSource, new: &SkillSource) -> bool {
    match (held, new) {
        (
            SkillSource::Git { url, path, .. },
            SkillSource::Git {
                url: new_url,
                path: new_path,
                ..
            },
        ) => url == new_url && path == new_path,
        _ => false,
    }
}

/// Every skill with the agent's choice about it.
async fn agent_skills(
    app: &AppState,
    ctx: &TenantCtx,
    agent: &AgentId,
) -> Result<Vec<AgentSkillView>, Refusal> {
    let chosen = app
        .db
        .agent_skills(ctx, agent)
        .await
        .map_err(|e| failure(&e))?;
    let library = app.db.list_skills(ctx).await.map_err(|e| failure(&e))?;
    let builtin = app.catalog.builtins().iter().map(|s| AgentSkillView {
        skill: builtin_summary(s, &chosen.off),
        enabled: !chosen.disabled_builtins.contains(&s.name),
    });
    let own = library.iter().map(|s| AgentSkillView {
        skill: summary(s, &chosen.off),
        enabled: chosen.library.iter().any(|c| c.name == s.name),
    });
    Ok(builtin.chain(own).collect())
}

/// `GET /v1/agents/{id}/skills`.
pub(crate) async fn agent_list(
    State(app): State<AppState>,
    principal: Principal,
    Path(id): Path<String>,
) -> Result<Json<AgentSkillsList>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    Ok(Json(AgentSkillsList {
        items: agent_skills(&app, &ctx, &agent).await?,
    }))
}

/// `PUT /v1/agents/{id}/skills/{name}`: offers a skill to the agent, or stops.
pub(crate) async fn agent_set(
    State(app): State<AppState>,
    principal: Principal,
    Path((id, name)): Path<(String, String)>,
    Json(body): Json<SetAgentSkillRequest>,
) -> Result<Json<AgentSkillView>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    let agent = seen_agent(&app, &ctx, id).await?;
    if app.catalog.is_builtin(&name) {
        app.db
            .set_agent_builtin_skill(&ctx, &agent, &name, body.enabled)
            .await
            .map_err(|e| failure(&e))?;
    } else if !app
        .db
        .set_agent_skill(&ctx, &agent, &name, body.enabled)
        .await
        .map_err(|e| failure(&e))?
    {
        return Err(not_found("skill"));
    }
    agent_skills(&app, &ctx, &agent)
        .await?
        .into_iter()
        .find(|s| s.skill.name == name)
        .map(Json)
        .ok_or_else(|| not_found("skill"))
}
