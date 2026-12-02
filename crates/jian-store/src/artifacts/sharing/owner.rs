//! The owner's side of sharing: the share's state, visibility, password and link.

use crate::artifacts::password::is_artifact_password_hash;
use crate::artifacts::{Artifact, ArtifactActor, ArtifactId};
use crate::secrets::{Secret, open_envelope, seal_envelope};
use crate::tokens::{TokenHash, generate_prefixed};
use crate::{Database, StoreError, TenantCtx};

use super::{
    ArtifactShare, ArtifactVisibility, NewLink, link_owner, no_links, text_of, well_formed,
};

impl Database {
    /// Makes a link for the artifact `id` and records where it goes. `None` where there are no
    /// links. `token` is one that already exists (an old Jian's public one); without it a new
    /// random one is made.
    pub(crate) async fn new_link(
        &self,
        ctx: &TenantCtx,
        id: &str,
        token: Option<&str>,
    ) -> Result<Option<NewLink>, StoreError> {
        const ACTION: &str = "make an artifact's link";
        if !self.artifact_links {
            return Ok(None);
        }
        let token = match token {
            Some(token) if well_formed(token) => Secret::new(token),
            Some(_) => return Err(StoreError::InvalidWorkspace("that is not a link's token")),
            None => generate_prefixed("")?,
        };
        let hash = TokenHash::of(token.expose());
        let dek = self.data_key(ctx.id()).await?;
        let envelope = seal_envelope(
            dek.expose(),
            ctx.id().as_str(),
            &link_owner(id),
            token.expose().as_bytes(),
        )?;
        let mut tx = self.platform_tx(ACTION).await?;
        sqlx::query(
            "INSERT INTO public_artifact_links (token_hash, tenant_id, artifact_id) \
             VALUES ($1, $2, $3)",
        )
        .bind(hash.as_str())
        .bind(ctx.id().as_str())
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(Some(NewLink { hash, envelope }))
    }

    /// Gives an artifact that has no link one, when this gateway has links. Each write only
    /// fills what is still empty, so two readers that race end with the same link.
    async fn ensure_link(&self, ctx: &TenantCtx, id: &str) -> Result<(), StoreError> {
        const ACTION: &str = "give an artifact its link";
        if !self.artifact_links {
            return Ok(());
        }
        let mut tx = self.begin(ctx).await?;
        let has: Option<Option<String>> =
            sqlx::query_scalar("SELECT link_hash FROM artifacts WHERE id = $1")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        if !matches!(has, Some(None)) {
            return Ok(());
        }
        let Some(link) = self.new_link(ctx, id, None).await? else {
            return Ok(());
        };
        let mut tx = self.begin(ctx).await?;
        let done = sqlx::query(
            "UPDATE artifacts SET link_hash = $2, link_envelope = $3 \
             WHERE id = $1 AND link_hash IS NULL",
        )
        .bind(id)
        .bind(link.hash.as_str())
        .bind(&link.envelope)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        if done.rows_affected() == 0 {
            self.forget_public_link(link.hash.as_str()).await;
        }
        Ok(())
    }

    /// How the artifact is shared. `Ok(None)` when the actor does not see it: whoever sees an
    /// artifact may copy its link.
    pub async fn artifact_share(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        id: &ArtifactId,
    ) -> Result<Option<ArtifactShare>, StoreError> {
        let Some(artifact) = self.artifact(ctx, actor, id).await? else {
            return Ok(None);
        };
        self.ensure_link(ctx, id.as_str()).await?;
        let mut tx = self.begin(ctx).await?;
        let envelope: Option<Vec<u8>> =
            sqlx::query_scalar("SELECT link_envelope FROM artifacts WHERE id = $1")
                .bind(id.as_str())
                .fetch_one(&mut *tx)
                .await
                .map_err(StoreError::query("read an artifact's link"))?;
        drop(tx);
        let token = match envelope {
            Some(envelope) => {
                let dek = self.data_key(ctx.id()).await?;
                Some(text_of(&open_envelope(
                    dek.expose(),
                    ctx.id().as_str(),
                    &link_owner(id.as_str()),
                    &envelope,
                )?)?)
            }
            None => None,
        };
        Ok(Some(ArtifactShare {
            visibility: artifact.visibility,
            token,
            has_password: artifact.has_password,
        }))
    }

    /// Opens or closes the artifact's link to anyone outside the home. Leaving `External`
    /// deletes the password. `Ok(None)` when the actor does not see it; [`StoreError::Conflict`]
    /// for `External` where there are no links.
    pub async fn set_artifact_visibility(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        id: &ArtifactId,
        visibility: ArtifactVisibility,
    ) -> Result<Option<Artifact>, StoreError> {
        const ACTION: &str = "change who can open an artifact";
        if self.artifact(ctx, actor, id).await?.is_none() {
            return Ok(None);
        }
        if visibility == ArtifactVisibility::External && !self.artifact_links {
            return Err(no_links());
        }
        if visibility == ArtifactVisibility::External {
            self.ensure_link(ctx, id.as_str()).await?;
        }
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE artifacts SET visibility = $2, \
             password_hash = CASE WHEN $2 = 'external' THEN password_hash END WHERE id = $1",
        )
        .bind(id.as_str())
        .bind(visibility.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.artifact(ctx, actor, id).await
    }

    /// Sets the password of an `external` artifact to the scrypt `hash` (see
    /// `hash_artifact_password`), or removes it with `None`. Replacing it ends every pass a
    /// reader holds, because a pass is signed with the hash. [`StoreError::Conflict`] unless the
    /// artifact is `external`; the rest as for [`Database::set_artifact_visibility`].
    pub async fn set_artifact_password(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        id: &ArtifactId,
        hash: Option<&str>,
    ) -> Result<Option<Artifact>, StoreError> {
        const ACTION: &str = "change an artifact's password";
        if hash.is_some_and(|hash| !is_artifact_password_hash(hash)) {
            return Err(StoreError::InvalidWorkspace("that is not a password hash"));
        }
        let Some(artifact) = self.artifact(ctx, actor, id).await? else {
            return Ok(None);
        };
        let only_external = || StoreError::Conflict("only an external link has a password");
        if artifact.visibility != ArtifactVisibility::External {
            return Err(only_external());
        }
        let mut tx = self.begin(ctx).await?;
        let done = sqlx::query(
            "UPDATE artifacts SET password_hash = $2 WHERE id = $1 AND visibility = 'external'",
        )
        .bind(id.as_str())
        .bind(hash)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        if done.rows_affected() == 0 {
            return Err(only_external());
        }
        self.artifact(ctx, actor, id).await
    }

    /// Replaces the artifact's link with a new one: the old token is a 404 from now on, and the
    /// passes given under it end. Visibility and password stay. Answers as
    /// [`Database::set_artifact_visibility`]; a [`StoreError::Conflict`] where there are no links.
    pub async fn rotate_artifact_link(
        &self,
        ctx: &TenantCtx,
        actor: ArtifactActor<'_>,
        id: &ArtifactId,
    ) -> Result<Option<Artifact>, StoreError> {
        const ACTION: &str = "change an artifact's link";
        if self.artifact(ctx, actor, id).await?.is_none() {
            return Ok(None);
        }
        let Some(link) = self.new_link(ctx, id.as_str(), None).await? else {
            return Err(no_links());
        };
        let mut tx = self.begin(ctx).await?;
        let old: Option<Option<String>> =
            sqlx::query_scalar("SELECT link_hash FROM artifacts WHERE id = $1 FOR UPDATE")
                .bind(id.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        let Some(old) = old else {
            drop(tx);
            self.forget_public_link(link.hash.as_str()).await;
            return Ok(None);
        };
        sqlx::query("UPDATE artifacts SET link_hash = $2, link_envelope = $3 WHERE id = $1")
            .bind(id.as_str())
            .bind(link.hash.as_str())
            .bind(&link.envelope)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        if let Some(old) = old {
            self.forget_public_link(&old).await;
        }
        self.artifact(ctx, actor, id).await
    }
}
