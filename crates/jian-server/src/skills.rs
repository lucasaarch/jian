//! The skill library: `/v1/skills*`, and which skills an agent uses: `/v1/agents/{id}/skills*`.
//!
//! Whoever is signed in to the home sees and changes the whole library, built-in skills first; a
//! built-in skill is read-only. What an agent uses is the home's choice too. A skill is named in a
//! path by its name, which is unique.

mod git_import;

use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::{Json, Router, routing};
use jian_protocol::client::{DeltaPayload, Topic};
use jian_protocol::skills::{
    AgentSkillView, AgentSkillsList, SetAgentSkillRequest, SkillGone, SkillOriginView,
    SkillSummary, SkillVersionView, SkillVersions, SkillView, SkillsList, SwitchSkillRequest,
    WriteSkillRequest,
};
use jian_skills::{RunSkill, SkillError, parse_skill};
use jian_store::{AgentId, MAX_LIBRARY_SKILLS, Skill, SkillDraft, SkillSource, TenantCtx};

use git_import::import;

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::shared::{failure, seen_agent};
use crate::http::{MAX_SMALL_BODY, Refusal, not_found, refuse, require_owner, tenant_ctx};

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

fn always_available() -> Refusal {
    refuse(
        StatusCode::CONFLICT,
        "builtin_skill",
        "a built-in skill ships with Jian and cannot be turned off",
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

fn builtin_summary(skill: &RunSkill) -> SkillSummary {
    SkillSummary {
        name: skill.name.clone(),
        description: skill.description.clone(),
        origin: SkillOriginView::Builtin,
        version: 0,
        requires_tools: skill.requires_tools.clone(),
        available: true,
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

fn builtin_view(skill: &RunSkill) -> SkillView {
    SkillView {
        summary: builtin_summary(skill),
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

/// The names switched off in the tenant.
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
        .map(builtin_summary)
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
    if let Some(builtin) = app.catalog.builtins().iter().find(|s| s.name == name) {
        return Ok(Json(builtin_view(builtin)));
    }
    let off = off(&app, &ctx).await?;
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

/// `PATCH /v1/skills/{name}`: on in the tenant, or off for every agent.
pub(crate) async fn switch(
    State(app): State<AppState>,
    principal: Principal,
    Path(name): Path<String>,
    Json(body): Json<SwitchSkillRequest>,
) -> Result<Json<SkillSummary>, Refusal> {
    require_owner(&principal)?;
    let ctx = tenant_ctx(&app, &principal.tenant).await?;
    if let Some(builtin) = app.catalog.builtins().iter().find(|s| s.name == name) {
        return if body.available {
            Ok(Json(builtin_summary(builtin)))
        } else {
            Err(always_available())
        };
    }
    if !app
        .db
        .switch_skill(&ctx, &name, false, body.available)
        .await
        .map_err(|e| failure(&e))?
    {
        return Err(not_found("skill"));
    }
    let off = off(&app, &ctx).await?;
    let skill = summary(&found(&app, &ctx, &name).await?, &off);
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
        skill: builtin_summary(s),
        enabled: true,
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
    if let Some(builtin) = app.catalog.builtins().iter().find(|s| s.name == name) {
        return if body.enabled {
            Ok(Json(AgentSkillView {
                skill: builtin_summary(builtin),
                enabled: true,
            }))
        } else {
            Err(always_available())
        };
    }
    if !app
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

/// The most bytes the body of a skill may have: the largest file that is imported, each byte at its
/// widest in JSON.
const MAX_SKILL_BODY: usize = 6 * jian_skills::MAX_SKILL_FILE_BYTES + 64 * 1024;

/// The skills' routes, and the skills each agent has switched on.
pub(crate) fn routes() -> Router<AppState> {
    let small = Router::new()
        .route("/v1/skills/import", routing::post(import))
        .route("/v1/skills/{name}/versions", routing::get(versions))
        .route("/v1/agents/{id}/skills", routing::get(agent_list))
        .route("/v1/agents/{id}/skills/{name}", routing::put(agent_set))
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY));
    let texts = Router::new()
        .route("/v1/skills", routing::get(list).post(create))
        .route(
            "/v1/skills/{name}",
            routing::get(get).put(put).patch(switch).delete(delete),
        )
        .layer(DefaultBodyLimit::max(MAX_SKILL_BODY));
    small.merge(texts)
}
