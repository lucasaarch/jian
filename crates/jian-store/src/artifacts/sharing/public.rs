//! What someone with the public link reads.

use crate::artifacts::ArtifactId;
use crate::machines::iso;
use crate::tokens::TokenHash;
use crate::{Database, StoreError, TenantId};
use jian_core::ArtifactKind;
use sqlx::AssertSqlSafe;

use super::{ArtifactVisibility, PublicArtifact, PublicLink, well_formed};

impl Database {
    /// The link a reader holds, if it is live: some artifact has exactly this token. `None` for
    /// a token that is malformed, unknown, replaced or whose artifact was deleted, all alike.
    pub async fn public_artifact_link(
        &self,
        token: &str,
    ) -> Result<Option<PublicLink>, StoreError> {
        const ACTION: &str = "open an artifact link";
        if !well_formed(token) {
            return Ok(None);
        }
        let hash = TokenHash::of(token);
        let mut tx = self.platform_tx(ACTION).await?;
        let row: Option<(String, String)> = sqlx::query_as(
            "SELECT tenant_id, artifact_id FROM public_artifact_links WHERE token_hash = $1",
        )
        .bind(hash.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        let Some((tenant, artifact)) = row else {
            return Ok(None);
        };
        let ctx = match self.tenant(TenantId::parse(&tenant)?).await {
            Ok(ctx) => ctx,
            Err(StoreError::TenantNotFound(_)) => return Ok(None),
            Err(error) => return Err(error),
        };
        let mut tx = self.begin(&ctx).await?;
        let found: Option<(String, Option<String>)> = sqlx::query_as(
            "SELECT visibility, password_hash FROM artifacts WHERE id = $1 AND link_hash = $2",
        )
        .bind(&artifact)
        .bind(hash.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        let Some((visibility, password_hash)) = found else {
            return Ok(None);
        };
        Ok(Some(PublicLink {
            tenant: ctx,
            artifact: ArtifactId::new(artifact),
            token: hash,
            visibility: ArtifactVisibility::parse(&visibility).ok_or(
                StoreError::InvalidWorkspace("a stored artifact has an unknown visibility"),
            )?,
            password_hash,
        }))
    }

    /// What a reader sees: the latest version of the artifact `link` opens. The caller has
    /// already decided that the reader may open it.
    pub async fn public_artifact(
        &self,
        link: &PublicLink,
    ) -> Result<Option<PublicArtifact>, StoreError> {
        let mut tx = self.begin(&link.tenant).await?;
        let row: Option<(String, String, i32, String, String)> =
            sqlx::query_as(AssertSqlSafe(format!(
                "SELECT a.kind, a.title, a.latest, v.content, {} FROM artifacts a \
                 JOIN artifact_versions v ON v.artifact_id = a.id AND v.version = a.latest \
                 WHERE a.id = $1 AND a.link_hash = $2",
                iso!("v.created_at")
            )))
            .bind(link.artifact.as_str())
            .bind(link.token.as_str())
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query("read an artifact by its link"))?;
        row.map(|(kind, title, version, content, updated_at)| {
            Ok(PublicArtifact {
                kind: ArtifactKind::parse(&kind).ok_or(StoreError::InvalidWorkspace(
                    "a stored artifact has an unknown kind",
                ))?,
                title,
                version,
                content,
                updated_at,
            })
        })
        .transpose()
    }

    /// Drops a link's row from the platform index. A failure is logged and nothing more: the
    /// row opens nothing once the tenant's own column no longer matches.
    pub(crate) async fn forget_public_link(&self, hash: &str) {
        const ACTION: &str = "forget an artifact link";
        let result = async {
            let mut tx = self.platform_tx(ACTION).await?;
            sqlx::query("DELETE FROM public_artifact_links WHERE token_hash = $1")
                .bind(hash)
                .execute(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
            tx.commit().await.map_err(StoreError::query(ACTION))
        }
        .await;
        if let Err(error) = result {
            tracing::warn!(%error, "could not drop an artifact link's index row");
        }
    }
}
