//! Spawning a subagent.

use crate::messages::{Append, Author, append};
use crate::threads::ThreadId;
use crate::tokens::random_id;
use crate::{Database, StoreError, TenantCtx};
use jian_core::{MessagePart, ThreadKind};
use sqlx::AssertSqlSafe;

use super::{COLUMNS, NewSubagent, Row, Spawn, Subagent, SubagentLimits, title};

impl Database {
    /// Starts a subagent for a tool call of a run, unless the call has one already or a limit is
    /// reached. The child thread holds the agent (a channel thread's child is a channel thread of
    /// the same agent); the brief is its first message, and the run that will work on it is made
    /// queued. The caller queues that run's job.
    pub async fn spawn_subagent(
        &self,
        ctx: &TenantCtx,
        new: &NewSubagent<'_>,
        limits: SubagentLimits,
    ) -> Result<Spawn, StoreError> {
        const ACTION: &str = "start a subagent";
        let mut tx = self.begin(ctx).await?;
        let known: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM subagents WHERE parent_run = $1 AND parent_call = $2"
        )))
        .bind(new.parent_run)
        .bind(new.parent_call)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if let Some(row) = known {
            return Ok(Spawn::Existing(row.try_into()?));
        }
        let parent_depth: i32 = sqlx::query_scalar(
            "SELECT COALESCE((SELECT depth FROM subagents WHERE child_thread = $1), 0)",
        )
        .bind(new.parent_thread.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if parent_depth >= limits.max_depth {
            return Ok(Spawn::TooDeep);
        }
        let running: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM subagents WHERE parent_run = $1 AND state = 'running'",
        )
        .bind(new.parent_run)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if running >= limits.max_running {
            return Ok(Spawn::TooMany);
        }

        let thread = random_id("thr_")?;
        let channel = sqlx::query_scalar::<_, String>("SELECT kind FROM threads WHERE id = $1")
            .bind(new.parent_thread.as_str())
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?
            .ok_or(StoreError::Vanished)?
            == ThreadKind::Channel.as_str();
        sqlx::query(
            "INSERT INTO threads (id, kind, title, owner_started, origin_agent_id, origin_channel, \
                                  origin_external_id) \
             VALUES ($1, CASE WHEN $5 THEN 'channel' ELSE 'group' END, $2, \
                     (SELECT owner_started FROM threads WHERE id = $3), \
                     CASE WHEN $5 THEN $4 END, CASE WHEN $5 THEN 'subagent' END, \
                     CASE WHEN $5 THEN $1 END)",
        )
        .bind(&thread)
        .bind(title(new.brief))
        .bind(new.parent_thread.as_str())
        .bind(new.agent.as_str())
        .bind(channel)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        sqlx::query("INSERT INTO thread_participants (thread_id, agent_id) VALUES ($1, $2)")
            .bind(&thread)
            .bind(new.agent.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        let child = ThreadId::new(thread.clone());
        let parts = [MessagePart::Text(new.brief.to_owned())];
        let brief = append(
            &mut tx,
            &Append {
                thread: &child,
                author: &Author::System,
                parts: &parts,
                reply_to: None,
                client_key: None,
                created_at: None,
                legacy_id: None,
            },
        )
        .await?
        .ok_or(StoreError::Vanished)?;
        let run = random_id("run_")?;
        sqlx::query(
            "INSERT INTO runs (id, thread_id, agent_id, trigger_seq, seen_seq, origin) \
             VALUES ($1, $2, $3, $4, $4, 'subagent')",
        )
        .bind(&run)
        .bind(&thread)
        .bind(new.agent.as_str())
        .bind(brief.message.seq)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let row: Row = sqlx::query_as(AssertSqlSafe(format!(
            "INSERT INTO subagents (child_thread, parent_thread, parent_run, parent_call, \
                                    child_run, agent_id, brief, depth, wait, tier) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING {COLUMNS}"
        )))
        .bind(&thread)
        .bind(new.parent_thread.as_str())
        .bind(new.parent_run)
        .bind(new.parent_call)
        .bind(&run)
        .bind(new.agent.as_str())
        .bind(new.brief)
        .bind(parent_depth + 1)
        .bind(new.wait)
        .bind(new.tier.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(Spawn::Made(row.try_into()?))
    }

    /// The one subagent `condition` (constant SQL over the table's columns) picks.
    pub(super) async fn subagent_one(
        &self,
        ctx: &TenantCtx,
        condition: &'static str,
        binds: &[&str],
    ) -> Result<Option<Subagent>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let sql = format!("SELECT {COLUMNS} FROM subagents WHERE {condition}");
        let mut query = sqlx::query_as::<_, Row>(AssertSqlSafe(sql));
        for bind in binds {
            query = query.bind(*bind);
        }
        let row = query
            .fetch_optional(&mut *tx)
            .await
            .map_err(StoreError::query("read a subagent"))?;
        row.map(Subagent::try_from).transpose()
    }
}
