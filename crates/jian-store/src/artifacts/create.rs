//! Creating an artifact.

use crate::projects::ProjectId;
use crate::threads::ThreadId;
use crate::tokens::random_id;
use crate::{Database, StoreError, TenantCtx};

use super::{
    Artifact, ArtifactActor, ArtifactAuthor, ArtifactId, ArtifactVersion, NewArtifact,
    checked_content, clean_title, tweaks_of,
};

impl Database {
    /// Makes an artifact with its first version. `Ok(None)` when the person names a thread or a
    /// project that is not there; [`StoreError::Denied`] for a channel's thread.
    pub async fn create_artifact(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        new: &NewArtifact,
    ) -> Result<Option<(Artifact, ArtifactVersion)>, StoreError> {
        const ACTION: &str = "create an artifact";
        let title = clean_title(&new.title)?;
        checked_content(new.kind, &new.content)?;
        let (thread, project) = match actor {
            ArtifactActor::Run { thread, .. } => (
                Some(thread.clone()),
                self.thread_project_id(ctx, thread).await?,
            ),
            ArtifactActor::Owner => {
                if let Some(thread) = &new.thread {
                    match self.thread_access(ctx, thread).await? {
                        None => return Ok(None),
                        Some((_, false)) => {
                            return Err(StoreError::Denied(
                                "a channel's conversation is read here, and written only by its agent",
                            ));
                        }
                        Some((_, true)) => {}
                    }
                }
                if let Some(project) = &new.project
                    && self.project(ctx, project).await?.is_none()
                {
                    return Ok(None);
                }
                let project = match (&new.project, &new.thread) {
                    (Some(project), _) => Some(project.clone()),
                    (None, Some(thread)) => self.thread_project_id(ctx, thread).await?,
                    (None, None) => None,
                };
                (new.thread.clone(), project)
            }
        };
        let author = actor.author();
        let (kind, who) = author.parts();
        let agent = match &author {
            ArtifactAuthor::Owner => None,
            ArtifactAuthor::Agent(agent) => Some(agent.as_str()),
        };
        let id = random_id("art_")?;
        // Every artifact starts `owner`: its link opens nothing, it has no password, and (on a
        // server) it has a link.
        let link = self.new_link(ctx, &id, None).await?;
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "INSERT INTO artifacts (id, kind, title, thread_id, project_id, created_by_agent, \
                link_hash, link_envelope) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(&id)
        .bind(new.kind.as_str())
        .bind(&title)
        .bind(thread.as_ref().map(ThreadId::as_str))
        .bind(project.as_ref().map(ProjectId::as_str))
        .bind(agent)
        .bind(link.as_ref().map(|l| l.hash.as_str()))
        .bind(link.as_ref().map(|l| &l.envelope))
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        sqlx::query(
            "INSERT INTO artifact_versions (artifact_id, version, content, tweaks, author_kind, \
                author_id) VALUES ($1, 1, $2, $3, $4, $5)",
        )
        .bind(&id)
        .bind(&new.content)
        .bind(tweaks_of(new.kind, &new.content))
        .bind(kind)
        .bind(who)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        let id = ArtifactId::new(id);
        let artifact = self
            .artifact(ctx, actor, &id)
            .await?
            .ok_or(StoreError::Vanished)?;
        let version = self
            .artifact_version(ctx, actor, &id, None)
            .await?
            .ok_or(StoreError::Vanished)?;
        Ok(Some((artifact, version)))
    }
}
