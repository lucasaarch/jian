//! Writing and reading one memory.

use crate::{AgentId, Database, StoreError, TenantCtx};
use sqlx::AssertSqlSafe;

use super::listing::origin_of;
use super::{COLUMNS, MAX_FLASH_HOURS, MAX_MEMORY_CHARS, Memory, MemoryWrite, Row, at, check_key};

impl Database {
    /// Writes a memory (see the module's note on versions and flash) and returns it.
    ///
    /// # Errors
    /// [`StoreError::InvalidWorkspace`] for a bad key, text or hours, or a missing agent;
    /// [`StoreError::VersionConflict`] when `expected_version` is not the current one.
    pub async fn write_memory(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        key: &str,
        write: &MemoryWrite,
        now_ms: i64,
    ) -> Result<Memory, StoreError> {
        const ACTION: &str = "write a memory";
        check_key(key)?;
        if write.content.trim().is_empty() || write.content.chars().count() > MAX_MEMORY_CHARS {
            return Err(StoreError::InvalidWorkspace(
                "a memory is 1 to 20000 characters",
            ));
        }
        if write
            .flash_hours
            .is_some_and(|h| !(1..=MAX_FLASH_HOURS).contains(&h))
        {
            return Err(StoreError::InvalidWorkspace(
                "a flash memory lasts 1 to 24 hours",
            ));
        }
        let mut tx = self.begin(ctx).await?;
        let agent_exists: Option<(String,)> = sqlx::query_as("SELECT id FROM agents WHERE id = $1")
            .bind(agent.as_str())
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        if agent_exists.is_none() {
            return Err(StoreError::InvalidWorkspace("no such agent"));
        }
        // Writers of one key take turns, also when the key does not exist yet.
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("memory:{}:{key}", agent.as_str()))
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        let current: Option<(i64, bool, bool)> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT version, expires_at IS NULL, COALESCE(expires_at <= {}, false) FROM memories \
             WHERE agent_id = $1 AND key = $2 FOR UPDATE",
            at("$3")
        )))
        .bind(agent.as_str())
        .bind(key)
        .bind(now_ms)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        // An expired memory is gone to the caller, so it is created again from version 1.
        let live = current.filter(|(_, permanent, expired)| *permanent || !*expired);
        let version = live.map_or(0, |(version, _, _)| version);
        if write.expected_version.is_some_and(|v| v != version) {
            return Err(StoreError::VersionConflict { current: version });
        }
        let permanent = live.is_some_and(|(_, permanent, _)| permanent);
        let hours = if permanent { None } else { write.flash_hours };
        let (kind, thread, participants) = origin_of(&mut tx, write.origin.as_ref()).await?;
        sqlx::query(AssertSqlSafe(format!(
            "INSERT INTO memories (agent_id, key, content, version, expires_at, origin_thread_id, \
                origin_kind, origin_participants, created_at, updated_at) \
             VALUES ($1, $2, $3, 1, \
                CASE WHEN $4::int IS NULL THEN NULL ELSE {now} + make_interval(hours => $4) END, \
                $5, $6, $7, {now}, {now}) \
             ON CONFLICT (agent_id, key) DO UPDATE SET content = EXCLUDED.content, \
                version = CASE WHEN {live} THEN memories.version + 1 ELSE 1 END, \
                expires_at = EXCLUDED.expires_at, \
                origin_thread_id = CASE WHEN $10 THEN memories.origin_thread_id \
                    ELSE EXCLUDED.origin_thread_id END, \
                origin_kind = CASE WHEN $10 THEN memories.origin_kind \
                    ELSE EXCLUDED.origin_kind END, \
                origin_participants = CASE WHEN $10 THEN memories.origin_participants \
                    ELSE EXCLUDED.origin_participants END, \
                created_at = CASE WHEN {live} THEN memories.created_at ELSE {now} END, \
                updated_at = {now}",
            now = at("$8"),
            live = "$9"
        )))
        .bind(agent.as_str())
        .bind(key)
        .bind(&write.content)
        .bind(hours.map(|h| i32::try_from(h).unwrap_or(i32::MAX)))
        .bind(thread)
        .bind(kind.as_str())
        .bind(participants)
        .bind(now_ms)
        .bind(live.is_some())
        .bind(live.is_some() && write.origin.is_none())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.memory(ctx, agent, key, now_ms)
            .await?
            .ok_or(StoreError::Vanished)
    }

    /// One live memory of the agent, whatever its origin.
    pub async fn memory(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        key: &str,
        now_ms: i64,
    ) -> Result<Option<Memory>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM memories m WHERE m.agent_id = $1 AND m.key = $2 \
             AND (m.expires_at IS NULL OR m.expires_at > {})",
            at("$3")
        )))
        .bind(agent.as_str())
        .bind(key)
        .bind(now_ms)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a memory"))?;
        row.map(Memory::try_from).transpose()
    }
}
