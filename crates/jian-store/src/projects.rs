//! Projects: a folder made in the panel that groups conversations, files and instructions, as in
//! Claude or ChatGPT. No project is tied to a repository; repositories are attachments
//! (`project_repos`), and files are knowledge (`project_files`).
//!
//! Like everything in a home, a project is seen and changed by whoever is signed in to it.
//!
//! # Threads
//!
//! See `project_threads`: a thread is in at most one project.

use sqlx::AssertSqlSafe;

use crate::agents::clean;
use crate::machines::{MAX_PAGE, Page, iso};
use crate::project_repos::{ProjectRepository, repositories_of};
use crate::tokens::{AccountId, random_id, subject_id};
use crate::{Database, StoreError, TenantCtx};

subject_id! {
    /// A project of a tenant.
    ProjectId,
}

/// The longest project name, in characters.
pub const MAX_PROJECT_NAME_CHARS: usize = 120;
/// The longest description, in characters.
pub const MAX_PROJECT_DESCRIPTION_CHARS: usize = 500;
/// The longest instructions, in characters.
pub const MAX_PROJECT_INSTRUCTIONS_CHARS: usize = 20_000;
/// The longest icon or color, in characters: an emoji or a name or a `#rrggbb`.
pub const MAX_PROJECT_STYLE_CHARS: usize = 32;

/// One project.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Project {
    /// Its id.
    pub id: ProjectId,
    /// Order of creation, for paging.
    pub seq: i64,
    /// Its name.
    pub name: String,
    /// What it is about, in a line or two.
    pub description: String,
    /// What to keep in mind in its conversations.
    pub instructions: String,
    /// An emoji or an icon name.
    pub icon: Option<String>,
    /// A color name or `#rrggbb`.
    pub color: Option<String>,
    /// Who made it.
    pub created_by: AccountId,
    /// The repositories attached, in the order they were.
    pub repositories: Vec<ProjectRepository>,
    /// When, as ISO 8601.
    pub created_at: String,
    /// When it last changed, as ISO 8601.
    pub updated_at: String,
}

/// What a new project says.
#[derive(Clone, Debug)]
pub struct NewProject {
    /// The name.
    pub name: String,
    /// What it is about.
    pub description: String,
    /// The instructions.
    pub instructions: String,
    /// The icon.
    pub icon: Option<String>,
    /// The color.
    pub color: Option<String>,
}

impl NewProject {
    /// A project with a name and nothing else.
    #[must_use]
    pub fn named(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            description: String::new(),
            instructions: String::new(),
            icon: None,
            color: None,
        }
    }
}

/// What to change; `None` leaves a field as it is.
#[derive(Clone, Debug, Default)]
pub struct ProjectPatch {
    /// A new name.
    pub name: Option<String>,
    /// A new description.
    pub description: Option<String>,
    /// New instructions.
    pub instructions: Option<String>,
    /// A new icon; `Some(None)` removes it.
    pub icon: Option<Option<String>>,
    /// A new color; `Some(None)` removes it.
    pub color: Option<Option<String>>,
}

/// Where a thread was and is after [`Database::set_thread_project`], so each side can be told.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThreadMove {
    /// The project it was in.
    pub from: Option<ProjectId>,
    /// The project it is in now.
    pub to: Option<ProjectId>,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    seq: i64,
    name: String,
    description: String,
    instructions: String,
    icon: Option<String>,
    color: Option<String>,
    created_by: String,
    created_at: String,
    updated_at: String,
}

impl Row {
    fn into_project(self, repositories: Vec<ProjectRepository>) -> Project {
        Project {
            id: ProjectId::new(self.id),
            seq: self.seq,
            name: self.name,
            description: self.description,
            instructions: self.instructions,
            icon: self.icon,
            color: self.color,
            created_by: AccountId::new(self.created_by),
            repositories,
            created_at: self.created_at,
            updated_at: self.updated_at,
        }
    }
}

pub(crate) const PROJECT_COLUMNS: &str = concat!(
    "p.id, p.seq, p.name, p.description, p.instructions, p.icon, p.color, p.created_by, ",
    iso!("p.created_at"),
    " AS created_at, ",
    iso!("p.updated_at"),
    " AS updated_at"
);

fn name_of(name: &str) -> Result<String, StoreError> {
    let name = clean(
        name,
        MAX_PROJECT_NAME_CHARS,
        "a project's name is 1 to 120 characters",
    )?;
    if name.is_empty() || name.contains('\n') {
        return Err(StoreError::InvalidWorkspace(
            "a project's name is 1 to 120 characters",
        ));
    }
    Ok(name)
}

fn style_of(text: Option<String>) -> Result<Option<String>, StoreError> {
    let Some(text) = text.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    if text.chars().count() > MAX_PROJECT_STYLE_CHARS || text.chars().any(char::is_control) {
        return Err(StoreError::InvalidWorkspace(
            "the icon or color is not valid",
        ));
    }
    Ok(Some(text))
}

impl Database {
    /// Makes a project, made by `creator`.
    pub async fn create_project(
        &self,
        ctx: &TenantCtx,
        creator: &AccountId,
        new: &NewProject,
    ) -> Result<Project, StoreError> {
        const ACTION: &str = "create a project";
        let name = name_of(&new.name)?;
        let description = clean(
            &new.description,
            MAX_PROJECT_DESCRIPTION_CHARS,
            "the description is too long",
        )?;
        let instructions = clean(
            &new.instructions,
            MAX_PROJECT_INSTRUCTIONS_CHARS,
            "the project's instructions are too long",
        )?;
        let icon = style_of(new.icon.clone())?;
        let color = style_of(new.color.clone())?;
        let id = random_id("prj_")?;
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            // `visibility` is read by nothing; it is filled only because its column has no default
            // until it is dropped.
            "INSERT INTO projects (id, name, description, instructions, icon, color, visibility, \
                created_by) VALUES ($1, $2, $3, $4, $5, $6, 'workspace', $7)",
        )
        .bind(&id)
        .bind(&name)
        .bind(&description)
        .bind(&instructions)
        .bind(&icon)
        .bind(&color)
        .bind(creator.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.project(ctx, &ProjectId::new(id))
            .await?
            .ok_or(StoreError::Vanished)
    }

    /// One project of the tenant.
    pub async fn project(
        &self,
        ctx: &TenantCtx,
        id: &ProjectId,
    ) -> Result<Option<Project>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {PROJECT_COLUMNS} FROM projects p WHERE p.id = $1"
        )))
        .bind(id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a project"))?;
        let Some(row) = row else {
            return Ok(None);
        };
        let repositories = repositories_of(&mut tx, std::slice::from_ref(&row.id))
            .await?
            .pop()
            .unwrap_or_default();
        Ok(Some(row.into_project(repositories)))
    }

    /// The tenant's projects, oldest first, after `after` (a [`Project::seq`]) when given,
    /// at most `limit` (never above [`MAX_PAGE`]).
    pub async fn list_projects(
        &self,
        ctx: &TenantCtx,
        after: Option<i64>,
        limit: u32,
    ) -> Result<Page<Project>, StoreError> {
        let limit = limit.clamp(1, MAX_PAGE);
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {PROJECT_COLUMNS} FROM projects p WHERE p.seq > $1 ORDER BY p.seq LIMIT $2"
        )))
        .bind(after.unwrap_or(0))
        .bind(i64::from(limit) + 1)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list projects"))?;
        let more = rows.len() > limit as usize;
        let rows: Vec<Row> = rows.into_iter().take(limit as usize).collect();
        let ids: Vec<String> = rows.iter().map(|r| r.id.clone()).collect();
        let repositories = repositories_of(&mut tx, &ids).await?;
        let items = rows
            .into_iter()
            .zip(repositories)
            .map(|(row, repos)| row.into_project(repos))
            .collect::<Vec<_>>();
        let next = if more {
            items.last().map(|p| p.seq)
        } else {
            None
        };
        Ok(Page { items, next })
    }

    /// Changes a project. `None` when there is no such project.
    pub async fn update_project(
        &self,
        ctx: &TenantCtx,
        id: &ProjectId,
        patch: &ProjectPatch,
    ) -> Result<Option<Project>, StoreError> {
        const ACTION: &str = "update a project";
        if self.project(ctx, id).await?.is_none() {
            return Ok(None);
        }
        let name = patch.name.as_deref().map(name_of).transpose()?;
        let description = patch
            .description
            .as_deref()
            .map(|d| {
                clean(
                    d,
                    MAX_PROJECT_DESCRIPTION_CHARS,
                    "the description is too long",
                )
            })
            .transpose()?;
        let instructions = patch
            .instructions
            .as_deref()
            .map(|i| {
                clean(
                    i,
                    MAX_PROJECT_INSTRUCTIONS_CHARS,
                    "the project's instructions are too long",
                )
            })
            .transpose()?;
        let icon = patch.icon.clone().map(style_of).transpose()?;
        let color = patch.color.clone().map(style_of).transpose()?;
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE projects SET name = COALESCE($2, name), \
                description = COALESCE($3, description), \
                instructions = COALESCE($4, instructions), \
                icon = CASE WHEN $5 THEN $6 ELSE icon END, \
                color = CASE WHEN $7 THEN $8 ELSE color END, updated_at = now() WHERE id = $1",
        )
        .bind(id.as_str())
        .bind(name)
        .bind(description)
        .bind(instructions)
        .bind(icon.is_some())
        .bind(icon.flatten())
        .bind(color.is_some())
        .bind(color.flatten())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.project(ctx, id).await
    }

    /// Deletes a project, its repository links, its thread links and its files (rows and bytes).
    /// The threads themselves stay. `false` when there is no such project.
    pub async fn delete_project(
        &self,
        ctx: &TenantCtx,
        id: &ProjectId,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "delete a project";
        if self.project(ctx, id).await?.is_none() {
            return Ok(false);
        }
        let mut tx = self.begin(ctx).await?;
        let keys: Vec<String> =
            sqlx::query_scalar("SELECT storage_key FROM project_files WHERE project_id = $1")
                .bind(id.as_str())
                .fetch_all(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        sqlx::query("DELETE FROM projects WHERE id = $1")
            .bind(id.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        // After the commit: a crash between leaves bytes with no row (garbage), never a row with
        // no bytes.
        self.drop_blobs(ctx, &keys).await;
        Ok(true)
    }
}
