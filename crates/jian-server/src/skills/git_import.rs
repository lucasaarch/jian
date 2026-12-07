//! Importing skills from a repository.

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use jian_protocol::skills::{ImportSkillRequest, SkillView};
use jian_skills::{GitAccess, GitSource, fetch, parse_skill};
use jian_store::{SkillDraft, SkillSource};

use crate::AppState;
use crate::http::auth::Principal;
use crate::http::shared::failure;
use crate::http::{Refusal, not_found, refuse, require_owner, tenant_ctx};

use super::{library, skill_failure};
/// The name a `SKILL.md` without one takes: the last part of its path, else the repository's.
pub(super) fn folder_name(url: &str, path: Option<&str>) -> String {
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
    Ok((status, Json(library(&app, &ctx).written(&skill).await?)))
}

/// Whether two sources are the same repository and path (the ref may differ).
pub(super) fn same_place(held: &SkillSource, new: &SkillSource) -> bool {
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
