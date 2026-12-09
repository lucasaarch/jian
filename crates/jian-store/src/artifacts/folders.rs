//! The folders the home keeps artifacts in. Flat, like a project is; deleting one only takes its artifacts out of it (they stay, unfiled).

use sqlx::AssertSqlSafe;

use crate::agents::clean;
use crate::artifacts::{ArtifactActor, artifact_visible_sql};
use crate::machines::iso;
use crate::tokens::{random_id, subject_id};
use crate::{Database, StoreError, TenantCtx};

subject_id! {
    /// A folder of artifacts.
    ArtifactFolderId,
}

/// The longest folder name, in characters.
pub const MAX_ARTIFACT_FOLDER_NAME_CHARS: usize = 80;

/// The most folders a home keeps. A folder is a label for a list, so the ceiling is a guard
/// against a loop, not a plan.
pub const MAX_ARTIFACT_FOLDERS: usize = 200;

/// One folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArtifactFolder {
    /// Its id.
    pub id: ArtifactFolderId,
    /// Its name.
    pub name: String,
    /// When, as ISO 8601.
    pub created_at: String,
}

type FolderRow = (String, String, String);

const FOLDER_COLUMNS: &str = concat!("id, name, ", iso!("created_at"), " AS created_at");

fn folder_of((id, name, created_at): FolderRow) -> ArtifactFolder {
    ArtifactFolder {
        id: ArtifactFolderId::new(id),
        name,
        created_at,
    }
}

fn clean_name(name: &str) -> Result<String, StoreError> {
    const WHY: &str = "a folder's name is 1 to 80 characters";
    let name = clean(name, MAX_ARTIFACT_FOLDER_NAME_CHARS, WHY)?;
    if name.is_empty() || name.contains('\n') {
        return Err(StoreError::InvalidWorkspace(WHY));
    }
    Ok(name)
}

/// A run sees a folder in its own thread or project, and only while every artifact in it is
/// visible to the run. A folder shared with an out-of-scope artifact cannot be changed by it.
pub(crate) fn folder_visible_sql(alias: &str, thread: &str) -> String {
    let artifact_visible = artifact_visible_sql("a", thread);
    format!(
        "({thread}::text IS NULL OR {alias}.thread_id = {thread} \
          OR ({alias}.project_id IS NOT NULL AND {alias}.project_id = \
              (SELECT tp.project_id FROM thread_projects tp WHERE tp.thread_id = {thread}))) \
         AND NOT EXISTS (SELECT 1 FROM artifacts a WHERE a.folder_id = {alias}.id \
                         AND NOT {artifact_visible})"
    )
}

impl Database {
    /// Makes a workspace folder for the owner.
    pub async fn create_artifact_folder(
        &self,
        ctx: &TenantCtx,
        name: &str,
    ) -> Result<ArtifactFolder, StoreError> {
        self.create_artifact_folder_for(ctx, ArtifactActor::Owner, name)
            .await
    }

    /// Makes a folder visible only in the run's thread and project, or workspace-wide for the
    /// owner.
    pub async fn create_artifact_folder_for(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        name: &str,
    ) -> Result<ArtifactFolder, StoreError> {
        const ACTION: &str = "create an artifact folder";
        let name = clean_name(name)?;
        let id = random_id("afo_")?;
        let (thread, project) = match actor {
            ArtifactActor::Owner => (None, None),
            ArtifactActor::Run { thread, .. } => (
                Some(thread.to_string()),
                self.thread_project_id(ctx, thread)
                    .await?
                    .map(|id| id.to_string()),
            ),
        };
        let mut tx = self.begin(ctx).await?;
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM artifact_folders")
            .fetch_one(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        if usize::try_from(count).unwrap_or(usize::MAX) >= MAX_ARTIFACT_FOLDERS {
            return Err(StoreError::Conflict("the workspace has too many folders"));
        }
        let row: FolderRow = sqlx::query_as(AssertSqlSafe(format!(
            "INSERT INTO artifact_folders (id, name, thread_id, project_id) \
             VALUES ($1, $2, $3, $4) \
             RETURNING {FOLDER_COLUMNS}"
        )))
        .bind(&id)
        .bind(&name)
        .bind(thread)
        .bind(project)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(folder_of(row))
    }

    /// The home's folders, oldest first.
    pub async fn list_artifact_folders(
        &self,
        ctx: &TenantCtx,
    ) -> Result<Vec<ArtifactFolder>, StoreError> {
        self.list_artifact_folders_for(ctx, ArtifactActor::Owner)
            .await
    }

    /// The folders visible to an actor, oldest first.
    pub async fn list_artifact_folders_for(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
    ) -> Result<Vec<ArtifactFolder>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<FolderRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {FOLDER_COLUMNS} FROM artifact_folders f WHERE {} ORDER BY f.seq",
            folder_visible_sql("f", "$1")
        )))
        .bind(actor.thread())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list artifact folders"))?;
        Ok(rows.into_iter().map(folder_of).collect())
    }

    /// One folder.
    pub async fn artifact_folder(
        &self,
        ctx: &TenantCtx,
        id: &ArtifactFolderId,
    ) -> Result<Option<ArtifactFolder>, StoreError> {
        self.artifact_folder_for(ctx, ArtifactActor::Owner, id)
            .await
    }

    /// One folder visible to an actor.
    pub async fn artifact_folder_for(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        id: &ArtifactFolderId,
    ) -> Result<Option<ArtifactFolder>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<FolderRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {FOLDER_COLUMNS} FROM artifact_folders f WHERE f.id = $1 AND {}",
            folder_visible_sql("f", "$2")
        )))
        .bind(id.as_str())
        .bind(actor.thread())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read an artifact folder"))?;
        Ok(row.map(folder_of))
    }

    /// Renames a folder. `None` for one that is not there.
    pub async fn rename_artifact_folder(
        &self,
        ctx: &TenantCtx,
        id: &ArtifactFolderId,
        name: &str,
    ) -> Result<Option<ArtifactFolder>, StoreError> {
        self.rename_artifact_folder_for(ctx, ArtifactActor::Owner, id, name)
            .await
    }

    /// Renames a folder the actor can see. A run cannot rename a folder that contains an
    /// artifact outside its thread or project.
    pub async fn rename_artifact_folder_for(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        id: &ArtifactFolderId,
        name: &str,
    ) -> Result<Option<ArtifactFolder>, StoreError> {
        let name = clean_name(name)?;
        let mut tx = self.begin(ctx).await?;
        let folder: Option<FolderRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {FOLDER_COLUMNS} FROM artifact_folders f WHERE f.id = $1 AND {} \
             FOR UPDATE OF f",
            folder_visible_sql("f", "$2")
        )))
        .bind(id.as_str())
        .bind(actor.thread())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("rename an artifact folder"))?;
        let Some(folder) = folder.map(folder_of) else {
            return Ok(None);
        };
        sqlx::query("UPDATE artifact_folders SET name = $2 WHERE id = $1")
            .bind(id.as_str())
            .bind(&name)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query("rename an artifact folder"))?;
        tx.commit()
            .await
            .map_err(StoreError::query("rename an artifact folder"))?;
        Ok(Some(ArtifactFolder { name, ..folder }))
    }

    /// Deletes a folder, leaving its artifacts unfiled. `false` for one that is not there.
    pub async fn delete_artifact_folder(
        &self,
        ctx: &TenantCtx,
        id: &ArtifactFolderId,
    ) -> Result<bool, StoreError> {
        self.delete_artifact_folder_for(ctx, ArtifactActor::Owner, id)
            .await
    }

    /// Deletes a visible folder, leaving its artifacts unfiled. A run cannot delete one that
    /// contains an artifact outside its thread or project.
    pub async fn delete_artifact_folder_for(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        id: &ArtifactFolderId,
    ) -> Result<bool, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let folder: Option<String> = sqlx::query_scalar(AssertSqlSafe(format!(
            "SELECT f.id FROM artifact_folders f WHERE f.id = $1 AND {} FOR UPDATE OF f",
            folder_visible_sql("f", "$2")
        )))
        .bind(id.as_str())
        .bind(actor.thread())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("delete an artifact folder"))?;
        if folder.is_none() {
            return Ok(false);
        }
        sqlx::query("DELETE FROM artifact_folders WHERE id = $1")
            .bind(id.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query("delete an artifact folder"))?;
        tx.commit()
            .await
            .map_err(StoreError::query("delete an artifact folder"))?;
        Ok(true)
    }
}
