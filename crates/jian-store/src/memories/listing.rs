//! Listing, deleting and purging memories.

use crate::threads::ThreadId;
use crate::{AgentId, Database, StoreError, TenantCtx};
use sqlx::AssertSqlSafe;

use super::{
    COLUMNS, MAX_MEMORY_PAGE, MAX_QUERY_CHARS, Memory, MemoryPage, MemoryQuery, OriginKind,
    RecallScope, Row, at, recall_sql,
};

impl Database {
    /// The agent's live memories that the query allows.
    pub async fn list_memories(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        query: &MemoryQuery,
        now_ms: i64,
    ) -> Result<MemoryPage, StoreError> {
        let MemoryQuery {
            scope,
            search,
            after,
            limit,
        } = query;
        let limit = i64::from((*limit).clamp(1, MAX_MEMORY_PAGE));
        let thread = match scope {
            RecallScope::Thread(thread) => Some(thread.as_str().to_owned()),
            RecallScope::Everything => None,
        };
        let words: Option<String> = search
            .as_deref()
            .map(|s| s.chars().take(MAX_QUERY_CHARS).collect::<String>())
            .filter(|s| !s.trim().is_empty());
        let document = "to_tsvector('simple', m.key || ' ' || m.content)";
        let filter =
            format!("AND ($6::text IS NULL OR {document} @@ plainto_tsquery('simple', $6))");
        let order = format!(
            "ORDER BY CASE WHEN $6::text IS NULL THEN 0 ELSE -ts_rank({document}, \
             plainto_tsquery('simple', $6)) END, m.key"
        );
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM memories m WHERE m.agent_id = $1 \
             AND (m.expires_at IS NULL OR m.expires_at > {now}) \
             AND ($2::text IS NULL OR m.key > $2) AND {recall} {filter} {order} LIMIT $5",
            now = at("$3"),
            recall = recall_sql(scope, "$4"),
        )))
        .bind(agent.as_str())
        .bind(if words.is_some() {
            None
        } else {
            after.as_deref()
        })
        .bind(now_ms)
        .bind(thread.unwrap_or_default())
        .bind(limit + 1)
        .bind(words.clone())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list memories"))?;
        let more = words.is_none() && i64::try_from(rows.len()).is_ok_and(|n| n > limit);
        let items = rows
            .into_iter()
            .take(usize::try_from(limit).unwrap_or(usize::MAX))
            .map(Memory::try_from)
            .collect::<Result<Vec<_>, _>>()?;
        let next = more.then(|| items.last().map(|m| m.key.clone())).flatten();
        Ok(MemoryPage { items, next })
    }

    /// Deletes a memory, and its links. `expected_version` as for a write. `false` when there was
    /// none (or it had expired).
    pub async fn delete_memory(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        key: &str,
        expected_version: Option<i64>,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "delete a memory";
        let mut tx = self.begin(ctx).await?;
        let found: Option<(i64,)> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT version FROM memories WHERE agent_id = $1 AND key = $2 \
             AND (expires_at IS NULL OR expires_at > {}) FOR UPDATE",
            at("$3")
        )))
        .bind(agent.as_str())
        .bind(key)
        .bind(now_ms)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let Some((version,)) = found else {
            return Ok(false);
        };
        if expected_version.is_some_and(|v| v != version) {
            return Err(StoreError::VersionConflict { current: version });
        }
        sqlx::query("DELETE FROM memories WHERE agent_id = $1 AND key = $2")
            .bind(agent.as_str())
            .bind(key)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(true)
    }

    /// Deletes the flash memories that ended before `now_ms`, in every agent of the tenant, and
    /// returns how many. Readers never see them anyway; this only frees the rows.
    pub async fn purge_memories(&self, ctx: &TenantCtx, now_ms: i64) -> Result<u64, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let gone = sqlx::query(AssertSqlSafe(format!(
            "DELETE FROM memories WHERE expires_at IS NOT NULL AND expires_at <= {}",
            at("$1")
        )))
        .bind(now_ms)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query("purge memories"))?
        .rows_affected();
        tx.commit()
            .await
            .map_err(StoreError::query("purge memories"))?;
        Ok(gone)
    }
}

/// The origin to store for a write made in `thread`: its kind and who is in it now.
pub(super) async fn origin_of(
    tx: &mut sqlx::PgConnection,
    thread: Option<&ThreadId>,
) -> Result<(OriginKind, Option<String>, Vec<String>), StoreError> {
    let Some(thread) = thread else {
        return Ok((OriginKind::Manual, None, Vec::new()));
    };
    let kind: Option<(String,)> = sqlx::query_as("SELECT kind FROM threads WHERE id = $1")
        .bind(thread.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a memory's origin"))?;
    let Some((kind,)) = kind else {
        return Err(StoreError::InvalidWorkspace("no such thread"));
    };
    let people: Vec<(String,)> = sqlx::query_as(
        "SELECT CASE WHEN agent_id IS NOT NULL THEN 'agent:' || agent_id \
                     ELSE 'external:' || external_id END \
         FROM thread_participants \
         WHERE thread_id = $1 AND left_at IS NULL ORDER BY id",
    )
    .bind(thread.as_str())
    .fetch_all(&mut *tx)
    .await
    .map_err(StoreError::query("read a memory's origin"))?;
    Ok((
        OriginKind::parse(&kind)?,
        Some(thread.as_str().to_owned()),
        people.into_iter().map(|(p,)| p).collect(),
    ))
}
