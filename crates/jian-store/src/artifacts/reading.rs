//! Reading artifacts, their versions and the list.

use crate::artifacts::folders::ArtifactFolderId;
use crate::machines::{MAX_PAGE, Page, iso};
use crate::projects::ProjectId;
use crate::threads::ThreadId;
use crate::{Database, StoreError, TenantCtx};
use jian_core::ArtifactKind;
use sqlx::AssertSqlSafe;

use super::{
    ARTIFACT_COLUMNS, Artifact, ArtifactActor, ArtifactAuthor, ArtifactFilter, ArtifactId,
    ArtifactVersion, ArtifactVersionInfo, Row, VERSION_COLUMNS, VersionRow, artifact_visible_sql,
};

impl Database {
    /// One artifact, when the actor sees it.
    pub async fn artifact(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        id: &ArtifactId,
    ) -> Result<Option<Artifact>, StoreError> {
        self.read_artifact(ctx, actor.thread(), id).await
    }

    /// One artifact of the home, as its owner sees it: what a change that has no author reads.
    pub(crate) async fn artifact_of_home(
        &self,
        ctx: &TenantCtx,
        id: &ArtifactId,
    ) -> Result<Option<Artifact>, StoreError> {
        self.read_artifact(ctx, None, id).await
    }

    async fn read_artifact(
        &self,
        ctx: &TenantCtx,
        thread: Option<&str>,
        id: &ArtifactId,
    ) -> Result<Option<Artifact>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {ARTIFACT_COLUMNS} FROM artifacts a WHERE a.id = $1 AND {}",
            artifact_visible_sql("a", "$2")
        )))
        .bind(id.as_str())
        .bind(thread)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read an artifact"))?;
        row.map(Row::into_artifact).transpose()
    }

    /// One version of an artifact with its content: `version`, or the latest without one.
    /// `None` when the actor does not see the artifact or it has no such version.
    pub async fn artifact_version(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        id: &ArtifactId,
        version: Option<i32>,
    ) -> Result<Option<ArtifactVersion>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<VersionRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {VERSION_COLUMNS} FROM artifacts a \
             JOIN artifact_versions v ON v.artifact_id = a.id \
             AND v.version = COALESCE($3, a.latest) WHERE a.id = $1 AND {}",
            artifact_visible_sql("a", "$2")
        )))
        .bind(id.as_str())
        .bind(actor.thread())
        .bind(version)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read an artifact's version"))?;
        row.map(VersionRow::into_version).transpose()
    }

    /// The versions of an artifact, oldest first, without their content. `None` when the actor
    /// does not see it.
    pub async fn artifact_versions(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        id: &ArtifactId,
    ) -> Result<Option<Vec<ArtifactVersionInfo>>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<(i32, String, Option<String>, i64, String)> =
            sqlx::query_as(AssertSqlSafe(format!(
                "SELECT v.version, v.author_kind, v.author_id, length(v.content)::bigint, {} \
             FROM artifacts a JOIN artifact_versions v ON v.artifact_id = a.id \
             WHERE a.id = $1 AND {} ORDER BY v.version",
                iso!("v.created_at"),
                artifact_visible_sql("a", "$2")
            )))
            .bind(id.as_str())
            .bind(actor.thread())
            .fetch_all(&mut *tx)
            .await
            .map_err(StoreError::query("list an artifact's versions"))?;
        if rows.is_empty() {
            return Ok(None);
        }
        rows.into_iter()
            .map(|(version, kind, author, chars, created_at)| {
                Ok(ArtifactVersionInfo {
                    version,
                    author: ArtifactAuthor::from_parts(&kind, author)?,
                    chars,
                    created_at,
                })
            })
            .collect::<Result<Vec<_>, StoreError>>()
            .map(Some)
    }

    /// The artifacts the actor sees that match `filter`, newest first; `Page::next` is the last
    /// `seq` returned, to pass as `before`. At most `limit` (never above [`MAX_PAGE`]).
    pub async fn list_artifacts(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        filter: &ArtifactFilter,
        before: Option<i64>,
        limit: u32,
    ) -> Result<Page<Artifact>, StoreError> {
        let limit = limit.clamp(1, MAX_PAGE);
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {ARTIFACT_COLUMNS} FROM artifacts a WHERE {} AND a.seq < $2 \
             AND ($3::text IS NULL OR a.thread_id = $3) \
             AND ($4::text IS NULL OR a.project_id = $4) \
             AND ($5::text IS NULL OR a.folder_id = $5) AND (NOT $6::boolean OR a.folder_id IS NULL) \
             AND ($7::boolean IS NULL OR a.pinned = $7) \
             AND ($8::text IS NULL OR a.kind = $8) \
             AND ($9::text IS NULL OR strpos(lower(a.title), lower($9)) > 0) \
             ORDER BY a.seq DESC LIMIT $10",
            artifact_visible_sql("a", "$1")
        )))
        .bind(actor.thread())
        .bind(before.unwrap_or(i64::MAX))
        .bind(filter.thread.as_ref().map(ThreadId::as_str))
        .bind(filter.project.as_ref().map(ProjectId::as_str))
        .bind(filter.folder.as_ref().map(ArtifactFolderId::as_str))
        .bind(filter.unfiled)
        .bind(filter.pinned)
        .bind(filter.kind.map(ArtifactKind::as_str))
        .bind(filter.query.as_deref().filter(|q| !q.trim().is_empty()))
        .bind(i64::from(limit) + 1)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list artifacts"))?;
        let more = rows.len() > limit as usize;
        let items = rows
            .into_iter()
            .take(limit as usize)
            .map(Row::into_artifact)
            .collect::<Result<Vec<_>, _>>()?;
        let next = if more {
            items.last().map(|a| a.seq)
        } else {
            None
        };
        Ok(Page { items, next })
    }
}
