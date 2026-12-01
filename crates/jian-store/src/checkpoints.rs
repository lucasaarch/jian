//! What compaction needs from the store: a thread's history read backwards, in pages, from
//! above its latest checkpoint; the checkpoints; and the claim that keeps one compaction per
//! thread at a time.
//!
//! These calls act as the agent's runtime, not as a member: they take a [`ThreadId`] and trust the
//! caller to have been given it by something that checked access. No route reaches them.

use jian_core::MessagePart;

use crate::machines::iso;
use crate::memories::at;
use crate::messages::decode_parts;
use crate::threads::ThreadId;
use crate::tokens::random_id;
use crate::{Database, StoreError, TenantCtx};

/// The most rows one history page returns.
pub const MAX_HISTORY_PAGE: u32 = 200;

/// A summary that stands for the messages of a thread up to `upto_seq`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Checkpoint {
    /// Its id.
    pub id: String,
    /// The thread.
    pub thread: ThreadId,
    /// The last message it covers.
    pub upto_seq: i64,
    /// What it says.
    pub summary: String,
    /// When it was made, as ISO 8601.
    pub created_at: String,
}

/// One message as a model reads it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistoryRow {
    /// Its place in the thread.
    pub seq: i64,
    /// Whether the thread's agent wrote it; every other author reads as the user.
    pub from_agent: bool,
    /// Which agent wrote it, when an agent did. A run reads its own agent's messages as its
    /// own and every other author's as the user's.
    pub agent: Option<String>,
    /// The text of its text parts, joined by a blank line.
    pub text: String,
    /// The run that wrote it, for a message a run wrote.
    pub run: Option<String>,
    /// The same text with what tools were given and returned cut short: how an older run is
    /// remembered. What people and agents said is whole in both.
    pub brief: String,
    /// What it holds, part by part.
    pub parts: Vec<MessagePart>,
}

impl HistoryRow {
    /// The text with only the parts at `places` cut short, as [`HistoryRow::brief`] has them.
    #[must_use]
    pub fn cut_at(&self, places: &[usize]) -> String {
        as_text(&self.parts, self.seq, |at| places.contains(&at))
    }
}

/// How much of a tool's input and of its result an older run keeps, in characters.
const BRIEF_INPUT_CHARS: usize = 300;
const BRIEF_RESULT_CHARS: usize = 400;

/// Where `text` is cut to keep `chars` characters, if it is longer.
fn cut_after(text: &str, chars: usize) -> Option<usize> {
    text.char_indices().nth(chars).map(|(end, _)| end)
}

/// A message's seq, author's kind, agent, parts and key.
type MessageRow = (i64, String, Option<String>, String, Option<String>);

/// The run in a message's key, `run:<id>:<step>:<half>`.
fn run_of(key: Option<&str>) -> Option<String> {
    let id = key?.strip_prefix("run:")?.split(':').next()?;
    Some(id.to_owned())
}

/// A message's parts as the plain text a model reads them in, with the tool parts `short` names
/// cut. Tool parts are lines: a structured call kept in old history could lose its pair at the
/// edge of the window. A result cut short says what it is read back by: `m`, the message's seq,
/// and its place there.
fn as_text(parts: &[MessagePart], seq: i64, short: impl Fn(usize) -> bool) -> String {
    let cut = |at, text: &str, chars| cut_after(text, chars).filter(|_| short(at));
    parts
        .iter()
        .enumerate()
        .filter_map(|(at, part)| match part {
            MessagePart::Text(text) => Some(text.clone()),
            MessagePart::ToolCall { name, input, .. } => {
                Some(match cut(at, input, BRIEF_INPUT_CHARS) {
                    Some(end) => {
                        let more = input.len() - end;
                        format!("[tool call {name}({}… ({more} bytes more))]", &input[..end])
                    }
                    None => format!("[tool call {name}({input})]"),
                })
            }
            MessagePart::ToolResult { text, is_error, .. } => {
                let kind = if *is_error { "error" } else { "result" };
                Some(match cut(at, text, BRIEF_RESULT_CHARS) {
                    Some(end) => {
                        let more = text.len() - end;
                        let start = &text[..end];
                        format!("[tool {kind}: {start}… ({more} bytes more: result m{seq}.{at})]")
                    }
                    None => format!("[tool {kind}: {text}]"),
                })
            }
            MessagePart::File {
                id,
                name,
                mime,
                size,
                ..
            } => Some(format!("[file {id}: {name}, {mime}, {size} bytes]")),
            MessagePart::Legacy { .. } => None,
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[derive(sqlx::FromRow)]
struct CheckpointRow {
    id: String,
    thread_id: String,
    upto_seq: i64,
    summary: String,
    created_at: String,
}

/// Something a person wrote in a thread.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PersonWords {
    /// The words.
    pub text: String,
    /// They came through an outside channel, from someone who is no member of the workspace.
    pub outside: bool,
}

/// How many messages of people are looked at for their words.
const MAX_PEOPLE_MESSAGES: i64 = 200;
/// How a message too long to keep ends.
const CUT_WORDS: &str = "… (the rest was left out)";

impl Database {
    /// The thread's latest checkpoint.
    pub async fn latest_checkpoint(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<Option<Checkpoint>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<CheckpointRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT id, thread_id, upto_seq, summary, {} AS created_at FROM thread_checkpoints \
             WHERE thread_id = $1 ORDER BY upto_seq DESC LIMIT 1",
            iso!("created_at")
        )))
        .bind(thread.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a checkpoint"))?;
        Ok(row.map(|r| Checkpoint {
            id: r.id,
            thread: ThreadId::new(r.thread_id),
            upto_seq: r.upto_seq,
            summary: r.summary,
            created_at: r.created_at,
        }))
    }

    /// Up to `limit` messages of the thread with `after_seq < seq < before_seq`, **newest first**.
    /// A deleted message is left out. This is the only read compaction does of messages, and it
    /// never goes below `after_seq` (the latest checkpoint), so what is read is the tail and a
    /// page, not the thread.
    pub async fn history_page(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        after_seq: i64,
        before_seq: Option<i64>,
        limit: u32,
    ) -> Result<Vec<HistoryRow>, StoreError> {
        let limit = i64::from(limit.clamp(1, MAX_HISTORY_PAGE));
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<MessageRow> = sqlx::query_as(
            "SELECT seq, author_kind, author_agent, parts::text, client_key FROM messages \
             WHERE thread_id = $1 AND seq > $2 AND seq < COALESCE($3, 9223372036854775807) \
               AND deleted_at IS NULL ORDER BY seq DESC LIMIT $4",
        )
        .bind(thread.as_str())
        .bind(after_seq)
        .bind(before_seq)
        .bind(limit)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read the history"))?;
        let mut out = Vec::with_capacity(rows.len());
        for (seq, author, agent, parts, key) in rows {
            let parts = decode_parts(&parts)?;
            out.push(HistoryRow {
                seq,
                from_agent: author == "agent",
                agent,
                text: as_text(&parts, seq, |_| false),
                run: run_of(key.as_deref()),
                brief: as_text(&parts, seq, |_| true),
                parts,
            });
        }
        Ok(out)
    }

    /// What people wrote in the thread before `before_seq`, oldest first: the newest of it that
    /// fits `max_bytes`, one message at most an eighth of that: what someone pasted does not crowd
    /// out what they asked for. What an agent or Jian wrote is nobody's
    /// words, and a deleted message is not said any more.
    pub async fn people_words(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        before_seq: i64,
        max_bytes: usize,
    ) -> Result<Vec<PersonWords>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT author_kind, parts::text FROM messages \
             WHERE thread_id = $1 AND seq < $2 AND deleted_at IS NULL \
               AND author_kind IN ('member', 'external') ORDER BY seq DESC LIMIT $3",
        )
        .bind(thread.as_str())
        .bind(before_seq)
        .bind(MAX_PEOPLE_MESSAGES)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read what people wrote"))?;
        let mut room = max_bytes;
        let mut words = Vec::new();
        for (author, parts) in rows {
            let parts = decode_parts(&parts)?;
            let said = parts.iter().filter_map(|part| match part {
                MessagePart::Text(text) => Some(text.trim()),
                _ => None,
            });
            let mut text = said.collect::<Vec<_>>().join("\n\n");
            if text.is_empty() {
                continue;
            }
            let most = max_bytes / 8;
            if text.len() > most {
                let mut end = most.saturating_sub(CUT_WORDS.len());
                while !text.is_char_boundary(end) {
                    end -= 1;
                }
                text.truncate(end);
                text.push_str(CUT_WORDS);
            }
            let Some(left) = room.checked_sub(text.len()) else {
                break;
            };
            room = left;
            words.push(PersonWords {
                text,
                outside: author == "external",
            });
        }
        words.reverse();
        Ok(words)
    }

    /// The `seq` of the thread's newest message, or 0.
    pub async fn last_seq(&self, ctx: &TenantCtx, thread: &ThreadId) -> Result<i64, StoreError> {
        let mut tx = self.begin(ctx).await?;
        sqlx::query_scalar("SELECT COALESCE(max(seq), 0) FROM messages WHERE thread_id = $1")
            .bind(thread.as_str())
            .fetch_one(&mut *tx)
            .await
            .map_err(StoreError::query("read the last message"))
    }

    /// Writes a checkpoint for the thread up to `upto_seq`. `false` when it would not move the
    /// latest one forward, or covers messages that are not there yet: a summary never goes
    /// backwards and never claims what was not read.
    pub async fn save_checkpoint(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        upto_seq: i64,
        summary: &str,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "save a checkpoint";
        let mut tx = self.begin(ctx).await?;
        let done = sqlx::query(
            "INSERT INTO thread_checkpoints (id, thread_id, upto_seq, summary) \
             SELECT $1, $2, $3, $4 \
             WHERE $3 > COALESCE((SELECT max(upto_seq) FROM thread_checkpoints WHERE thread_id = $2), 0) \
               AND $3 <= COALESCE((SELECT max(seq) FROM messages WHERE thread_id = $2), 0) \
             ON CONFLICT DO NOTHING",
        )
        .bind(random_id("ckp_")?)
        .bind(thread.as_str())
        .bind(upto_seq)
        .bind(summary)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(done > 0)
    }

    /// Claims the thread's compaction for `ttl_ms`: `false` when another holds a claim that has
    /// not run out. A claim that ran out is taken over.
    pub async fn claim_compaction(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        ttl_ms: i64,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "claim a compaction";
        let mut tx = self.begin(ctx).await?;
        let done = sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO thread_compactions (thread_id, lease_until) VALUES ($1, {until}) \
             ON CONFLICT (thread_id) DO UPDATE SET lease_until = EXCLUDED.lease_until \
             WHERE thread_compactions.lease_until <= {now}",
            until = at("$2"),
            now = at("$3")
        )))
        .bind(thread.as_str())
        .bind(now_ms.saturating_add(ttl_ms))
        .bind(now_ms)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(done > 0)
    }

    /// Gives the claim back.
    pub async fn release_compaction(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<(), StoreError> {
        let mut tx = self.begin(ctx).await?;
        sqlx::query("DELETE FROM thread_compactions WHERE thread_id = $1")
            .bind(thread.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query("release a compaction"))?;
        tx.commit()
            .await
            .map_err(StoreError::query("release a compaction"))
    }
}
