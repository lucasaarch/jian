//! Which of an agent's memories may come into a conversation by themselves, and which of those are
//! about what is being said.
//!
//! [`RecallScope`](crate::RecallScope) is what a person managing an agent is shown. This is stricter,
//! as what is found here goes into what a model is told and from there into an answer, with nobody
//! looking at it first. A memory learned in a conversation is found there, and elsewhere only where
//! everybody present was there when it was learned:
//!
//! - from a direct chat or a group: in a thread of the workspace whose people and agents were all in
//!   it then. A chat of an outside app is never one: who reads it there is not known;
//! - from a chat of an outside app: only in that same chat;
//! - from the old Jian, whose conversation is unknown: in a thread of the workspace where the
//!   agent's maker is the only one with it;
//! - written by a person outside any conversation: everywhere. It was given to the agent to use.
//!
//! The links of a memory are held to the same: a link does not carry a memory where it may not go.
//!
//! What a memory is about is told by words alone: those it shares with what was said, each worth
//! more the fewer memories have it. A word many of them have says nothing and is not counted.

use sqlx::AssertSqlSafe;

use crate::memories::{COLUMNS, Memory, Row, at};
use crate::threads::ThreadId;
use crate::{AgentId, Database, StoreError, TenantCtx};

/// The most memories found for what was said, before the ones linked to them.
pub const MAX_RECALLED: i64 = 30;
/// A word that more memories have than this, and than a quarter of them, is not counted.
const COMMON_FROM: i32 = 3;

/// A memory found for what is being said.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recalled {
    /// The memory.
    pub memory: Memory,
    /// The memory it is linked to, when that is why it was found.
    pub with: Option<String>,
}

/// The SQL condition of the module's rule over a memory `m`, in the thread of placeholder `t`.
/// Constants only.
fn recallable(t: &str) -> String {
    let who = |p: &str| {
        format!(
            "CASE WHEN {p}.account_id IS NOT NULL THEN 'member:' || {p}.account_id \
                  WHEN {p}.agent_id IS NOT NULL THEN 'agent:' || {p}.agent_id \
                  ELSE 'external:' || {p}.external_id END"
        )
    };
    let inside = format!("EXISTS (SELECT 1 FROM threads WHERE id = {t} AND kind <> 'channel')");
    let present =
        format!("FROM thread_participants p WHERE p.thread_id = {t} AND p.left_at IS NULL");
    format!(
        "(m.origin_kind = 'manual' OR m.origin_thread_id = {t} \
          OR (m.origin_kind IN ('dm', 'group') AND {inside} \
              AND EXISTS (SELECT 1 {present} AND p.account_id IS NOT NULL) \
              AND NOT EXISTS (SELECT 1 {present} \
                              AND NOT ({member} = ANY (m.origin_participants)))) \
          OR (m.origin_kind = 'imported' AND {inside} \
              AND EXISTS (SELECT 1 {present} AND p.account_id IS NOT NULL) \
              AND NOT EXISTS (SELECT 1 {present} AND (p.external_id IS NOT NULL \
                              OR p.agent_id <> m.agent_id)) \
              AND NOT EXISTS (SELECT 1 {present} AND p.account_id IS NOT NULL AND p.account_id <> \
                              (SELECT created_by FROM agents WHERE id = m.agent_id))))",
        member = who("p"),
    )
}

impl Database {
    /// The agent's memories that may come into `thread` and share words with what was said, best
    /// first, then the ones linked to those. `words` are single words, lower case; the search
    /// reads them as words and nothing else.
    pub async fn recall_memories(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        thread: &ThreadId,
        words: &[String],
        now_ms: i64,
    ) -> Result<Vec<Recalled>, StoreError> {
        const ACTION: &str = "recall memories";
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let mut tx = self.begin(ctx).await?;
        let live = format!(
            "m.agent_id = $1 AND (m.expires_at IS NULL OR m.expires_at > {}) AND {}",
            at("$2"),
            recallable("$3")
        );
        let found: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "WITH live AS MATERIALIZED ( \
                SELECT m.key, to_tsvector('simple', m.key || ' ' || m.content) AS words \
                FROM memories m WHERE {live}), \
             counted AS ( \
                SELECT w, plainto_tsquery('simple', w) AS q, count(*)::float8 AS having_it, \
                       (SELECT count(*) FROM live)::float8 AS every \
                FROM unnest($4::text[]) w \
                JOIN live ON live.words @@ plainto_tsquery('simple', w) GROUP BY w), \
             scored AS ( \
                SELECT live.key, sum(ln(1 + every / having_it)) AS score \
                FROM live JOIN counted ON live.words @@ counted.q \
                WHERE having_it <= GREATEST({COMMON_FROM}, every / 4) GROUP BY live.key) \
             SELECT {COLUMNS} FROM scored JOIN memories m ON m.agent_id = $1 AND m.key = scored.key \
             ORDER BY scored.score DESC, m.updated_at DESC, m.key LIMIT {MAX_RECALLED}"
        )))
        .bind(agent.as_str())
        .bind(now_ms)
        .bind(thread.as_str())
        .bind(words)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let keys: Vec<String> = found.iter().map(|row| row.key.clone()).collect();
        let pairs: Vec<(String, String)> = sqlx::query_as(
            "SELECT k, CASE WHEN l.a_key = k THEN l.b_key ELSE l.a_key END AS other \
             FROM unnest($2::text[]) WITH ORDINALITY AS found(k, place) \
             JOIN memory_links l ON l.agent_id = $1 AND (l.a_key = k OR l.b_key = k) \
             ORDER BY place, other",
        )
        .bind(agent.as_str())
        .bind(&keys)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let others: Vec<String> = pairs.iter().map(|(_, other)| other.clone()).collect();
        let linked: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM memories m WHERE {live} AND m.key = ANY ($4::text[]) \
             AND NOT m.key = ANY ($5::text[])"
        )))
        .bind(agent.as_str())
        .bind(now_ms)
        .bind(thread.as_str())
        .bind(&others)
        .bind(&keys)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let mut recalled = Vec::with_capacity(found.len() + linked.len());
        for row in found {
            recalled.push(Recalled {
                memory: row.try_into()?,
                with: None,
            });
        }
        // In the order of what they are linked to, each once.
        let mut linked: Vec<Memory> = linked
            .into_iter()
            .map(Memory::try_from)
            .collect::<Result<_, _>>()?;
        for (with, other) in pairs {
            if let Some(at) = linked.iter().position(|memory| memory.key == other) {
                recalled.push(Recalled {
                    memory: linked.remove(at),
                    with: Some(with),
                });
            }
        }
        Ok(recalled)
    }

    /// One live memory of the agent, if it may come into `thread`.
    pub async fn recallable_memory(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        thread: &ThreadId,
        key: &str,
        now_ms: i64,
    ) -> Result<Option<Memory>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM memories m WHERE m.agent_id = $1 AND m.key = $4 \
             AND (m.expires_at IS NULL OR m.expires_at > {}) AND {}",
            at("$2"),
            recallable("$3")
        )))
        .bind(agent.as_str())
        .bind(now_ms)
        .bind(thread.as_str())
        .bind(key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("recall a memory"))?;
        row.map(Memory::try_from).transpose()
    }
}
