//! Naming and putting away a group conversation. Who is in one is in [`crate::threads`].
//!
//! A group is the owner's own room with their agents, so only a member in it renames or deletes
//! it, and only a group: a direct chat is an agent's home and a channel thread is the channel's.
//! "Delete" archives: the row stays (runs and messages hang on it), and every listing skips it.

use jian_core::ThreadKind;

use crate::agents::Viewer;
use crate::threads::clean_title;
use crate::{Database, StoreError, TenantCtx, Thread, ThreadId};

impl Database {
    /// `None` when the viewer does not see the thread; an error when they are not in it or it is
    /// not a group.
    async fn group_to_change(
        &self,
        ctx: &TenantCtx,
        viewer: &Viewer,
        thread: &ThreadId,
    ) -> Result<Option<()>, StoreError> {
        let Some((kind, member)) = self.thread_access(ctx, viewer, thread).await? else {
            return Ok(None);
        };
        if !member {
            return Err(StoreError::Denied("only people in a thread change it"));
        }
        if kind != ThreadKind::Group {
            return Err(StoreError::InvalidWorkspace("only a group is changed so"));
        }
        Ok(Some(()))
    }

    /// Gives a group a new name. An empty name is refused: a group is found by it.
    pub async fn rename_group(
        &self,
        ctx: &TenantCtx,
        viewer: &Viewer,
        thread: &ThreadId,
        title: &str,
    ) -> Result<Option<Thread>, StoreError> {
        let Some(title) = clean_title(Some(title))? else {
            return Err(StoreError::InvalidWorkspace("a group needs a name"));
        };
        if self.group_to_change(ctx, viewer, thread).await?.is_none() {
            return Ok(None);
        }
        let mut tx = self.begin(ctx).await?;
        sqlx::query("UPDATE threads SET title = $2 WHERE id = $1")
            .bind(thread.as_str())
            .bind(&title)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query("rename a group"))?;
        tx.commit()
            .await
            .map_err(StoreError::query("rename a group"))?;
        self.thread(ctx, viewer, thread).await
    }

    /// Puts a group away, and gives it back as it was left (with `archived` set). `None` when the
    /// viewer does not see it. From then on nobody sees it: see [`crate::threads::thread_visible_sql`].
    pub async fn archive_group(
        &self,
        ctx: &TenantCtx,
        viewer: &Viewer,
        thread: &ThreadId,
    ) -> Result<Option<Thread>, StoreError> {
        if self.group_to_change(ctx, viewer, thread).await?.is_none() {
            return Ok(None);
        }
        let Some(mut found) = self.thread(ctx, viewer, thread).await? else {
            return Ok(None);
        };
        let mut tx = self.begin(ctx).await?;
        sqlx::query("UPDATE threads SET archived_at = now() WHERE id = $1 AND archived_at IS NULL")
            .bind(thread.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query("put a group away"))?;
        tx.commit()
            .await
            .map_err(StoreError::query("put a group away"))?;
        found.archived = true;
        Ok(Some(found))
    }
}
