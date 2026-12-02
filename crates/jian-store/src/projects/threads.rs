//! Which project a thread is in, and what a conversation inside a project is told.
//!
//! A thread is in at most one project (the primary key of `thread_projects` is the thread), and
//! moving it is one statement, so it is never in two.

use crate::machines::{MAX_PAGE, Page};
use crate::projects::files::ProjectFile;
use crate::projects::{Project, ProjectId, ThreadMove};
use crate::threads::{Thread, ThreadId};
use crate::{Database, StoreError, TenantCtx};

/// What the agent loop adds to a conversation that is in a project: the instructions, the
/// repositories attached and the files it may read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectContext {
    /// The project, with its instructions and repositories.
    pub project: Project,
    /// Its files, oldest first, without their bytes.
    pub files: Vec<ProjectFile>,
}

impl Database {
    /// Puts the thread in `project`, or in none with `None`, taking it out of the one it was in.
    /// `Ok(None)` when there is no such thread or project; [`StoreError::Denied`] for a channel's.
    pub async fn set_thread_project(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        project: Option<&ProjectId>,
    ) -> Result<Option<ThreadMove>, StoreError> {
        const ACTION: &str = "move a thread to a project";
        match self.thread_access(ctx, thread).await? {
            None => return Ok(None),
            Some((_, false)) => {
                return Err(StoreError::Denied(
                    "a channel's conversation is read here, and written only by its agent",
                ));
            }
            Some((_, true)) => {}
        }
        if let Some(project) = project
            && self.project(ctx, project).await?.is_none()
        {
            return Ok(None);
        }
        let mut tx = self.begin(ctx).await?;
        let from: Option<String> = sqlx::query_scalar(
            "SELECT project_id FROM thread_projects WHERE thread_id = $1 FOR UPDATE",
        )
        .bind(thread.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        match project {
            Some(project) => {
                sqlx::query(
                    "INSERT INTO thread_projects (thread_id, project_id) VALUES ($1, $2) \
                     ON CONFLICT (thread_id) DO UPDATE SET project_id = EXCLUDED.project_id",
                )
                .bind(thread.as_str())
                .bind(project.as_str())
                .execute(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
            }
            None => {
                sqlx::query("DELETE FROM thread_projects WHERE thread_id = $1")
                    .bind(thread.as_str())
                    .execute(&mut *tx)
                    .await
                    .map_err(StoreError::query(ACTION))?;
            }
        }
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(Some(ThreadMove {
            from: from.map(ProjectId::new),
            to: project.cloned(),
        }))
    }

    /// The project a thread is in. The outer `None`: there is no such thread. The inner `None`:
    /// it is in none.
    pub async fn thread_project(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<Option<Option<Project>>, StoreError> {
        if self.thread_kind(ctx, thread).await?.is_none() {
            return Ok(None);
        }
        let Some(id) = self.thread_project_id(ctx, thread).await? else {
            return Ok(Some(None));
        };
        self.project(ctx, &id).await.map(Some)
    }

    /// The id of the project a thread is in.
    pub(crate) async fn thread_project_id(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<Option<ProjectId>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let id: Option<String> =
            sqlx::query_scalar("SELECT project_id FROM thread_projects WHERE thread_id = $1")
                .bind(thread.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query("read a thread's project"))?;
        Ok(id.map(ProjectId::new))
    }

    /// What the agent loop tells a run about the project of `thread`, or `None` when the thread is
    /// in none.
    pub async fn project_context(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<Option<ProjectContext>, StoreError> {
        let Some(id) = self.thread_project_id(ctx, thread).await? else {
            return Ok(None);
        };
        let Some(project) = self.project(ctx, &id).await? else {
            return Ok(None);
        };
        let files = self.files_of(ctx, &id).await?;
        Ok(Some(ProjectContext { project, files }))
    }

    /// The threads of a project, newest first; `Page::next` is the last `seq` returned, to pass
    /// as `before`. `None` when there is no such project.
    pub async fn list_project_threads(
        &self,
        ctx: &TenantCtx,
        project: &ProjectId,
        before: Option<i64>,
        limit: u32,
    ) -> Result<Option<Page<Thread>>, StoreError> {
        if self.project(ctx, project).await?.is_none() {
            return Ok(None);
        }
        let limit = limit.clamp(1, MAX_PAGE);
        let mut tx = self.begin(ctx).await?;
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT t.id FROM threads t JOIN thread_projects tp ON tp.thread_id = t.id \
             WHERE tp.project_id = $1 AND t.seq < $2 AND t.archived_at IS NULL \
             ORDER BY t.seq DESC LIMIT $3",
        )
        .bind(project.as_str())
        .bind(before.unwrap_or(i64::MAX))
        .bind(i64::from(limit) + 1)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list a project's threads"))?;
        drop(tx);
        let more = ids.len() > limit as usize;
        let mut items = Vec::new();
        for id in ids.into_iter().take(limit as usize) {
            if let Some(thread) = self.thread(ctx, &ThreadId::new(id)).await? {
                items.push(thread);
            }
        }
        let next = if more {
            items.last().map(|t| t.seq)
        } else {
            None
        };
        Ok(Some(Page { items, next }))
    }
}
