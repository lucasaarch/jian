//! What a model is shown of a thread: its latest summary, then the newest messages that fit.
//!
//! The history is read **backwards** in pages from the newest message and stops as soon as the
//! token budget is spent or the latest checkpoint is reached, so the rows read (and the memory
//! held) follow the budget, not the length of the thread. A thread of a million messages costs the
//! same to start a turn on as one of fifty.
//!
//! There is no tokenizer here: a token is estimated as four bytes of text, which errs a little
//! high for English and low for scripts that take more bytes per token. The compaction trigger
//! leaves a fifth of the window free for that error.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;

use jian_core::MessagePart;
use jian_store::{Checkpoint, Database, HistoryRow, StoreError, TenantCtx, ThreadId};

use crate::in_run::compact_point;
use crate::results::SAME;

/// Bytes of text that stand for one token in every estimate.
pub const BYTES_PER_TOKEN: u64 = 4;
/// How many messages one page of history holds.
pub const PAGE: u32 = 50;
/// How many of the newest runs keep what their tools were given and returned. Older ones keep the
/// start of it, which says what was done and what the rest is read back by. One: what is whole
/// this turn and cut the next is paid for and not read from the cache again.
pub const WHOLE_RUNS: usize = 1;
/// The share of the model's input at which a conversation is summarized, in percent.
pub const COMPACT_AT_PERCENT: u64 = 80;
/// How much of the history a turn may be sent has to be filled for a summary to be due once the
/// run is over, in percent. Late on purpose: a run that fills its context summarizes it by itself
/// and reads it from the cache, which the job cannot.
const DUE_PERCENT: u64 = 90;

/// Tokens a text is estimated to take.
#[must_use]
pub fn estimate_tokens(text: &str) -> u64 {
    u64::try_from(text.len())
        .unwrap_or(u64::MAX)
        .div_ceil(BYTES_PER_TOKEN)
}

/// Where history is read from. The database implements it ([`StoreHistory`]); a test implements
/// it to count what is read.
pub trait History: Send + Sync {
    /// The thread's latest checkpoint.
    fn checkpoint(
        &self,
        thread: &ThreadId,
    ) -> impl Future<Output = Result<Option<Checkpoint>, StoreError>> + Send;

    /// One page, newest first, of the messages with `after_seq < seq < before_seq`.
    fn page(
        &self,
        thread: &ThreadId,
        after_seq: i64,
        before_seq: Option<i64>,
        limit: u32,
    ) -> impl Future<Output = Result<Vec<HistoryRow>, StoreError>> + Send;
}

/// History in a tenant's database.
pub struct StoreHistory<'a> {
    /// The database.
    pub db: &'a Database,
    /// The tenant.
    pub ctx: &'a TenantCtx,
}

impl History for StoreHistory<'_> {
    fn checkpoint(
        &self,
        thread: &ThreadId,
    ) -> impl Future<Output = Result<Option<Checkpoint>, StoreError>> + Send {
        self.db.latest_checkpoint(self.ctx, thread)
    }

    fn page(
        &self,
        thread: &ThreadId,
        after_seq: i64,
        before_seq: Option<i64>,
        limit: u32,
    ) -> impl Future<Output = Result<Vec<HistoryRow>, StoreError>> + Send {
        self.db
            .history_page(self.ctx, thread, after_seq, before_seq, limit)
    }
}

/// What to put in the prompt for a thread.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Context {
    /// The latest summary, which stands for everything up to `summarized_to`.
    pub summary: Option<String>,
    /// The last message the summary covers; 0 with no summary.
    pub summarized_to: i64,
    /// The newest messages that fit, oldest first.
    pub messages: Vec<HistoryRow>,
    /// Estimated tokens of the summary and the messages.
    pub tokens: u64,
    /// Messages after the summary did not fit and were left out.
    pub dropped: bool,
    /// Messages read from the history to build this, which is what bounds the memory used.
    pub rows_read: usize,
}

/// Builds the context for `thread` within `budget_tokens`. The newest message is always kept,
/// even when it alone is over the budget: the model must see what it is answering.
pub async fn build_context<H: History>(
    history: &H,
    thread: &ThreadId,
    budget_tokens: u64,
) -> Result<Context, StoreError> {
    let checkpoint = history.checkpoint(thread).await?;
    let (summary, floor) = match checkpoint {
        Some(c) => (Some(c.summary), c.upto_seq),
        None => (None, 0),
    };
    let mut tokens = summary.as_deref().map_or(0, estimate_tokens);
    let mut kept: Vec<HistoryRow> = Vec::new();
    let mut rows_read = 0;
    let mut before = None;
    let mut recalled = Recalled::default();
    let mut dropped = false;
    'pages: loop {
        let page = history.page(thread, floor, before, PAGE).await?;
        rows_read += page.len();
        let full = page.len() >= PAGE as usize;
        for mut row in page {
            recalled.render(&mut row);
            let cost = estimate_tokens(&row.text);
            if !kept.is_empty() && tokens + cost > budget_tokens {
                dropped = true;
                break 'pages;
            }
            tokens += cost;
            before = Some(row.seq);
            kept.push(row);
        }
        if !full {
            break;
        }
    }
    kept.reverse();
    for (at, places) in superseded(&kept, recalled.whole()) {
        let row = &mut kept[at];
        let was = estimate_tokens(&row.text);
        row.text = row.cut_at(&places);
        tokens -= was.saturating_sub(estimate_tokens(&row.text));
    }
    Ok(Context {
        summary,
        summarized_to: floor,
        messages: kept,
        tokens,
        dropped,
        rows_read,
    })
}

/// What a model is shown of the runs of a thread, read newest first.
#[derive(Default)]
pub(crate) struct Recalled(Vec<String>);

impl Recalled {
    /// The runs that are whole.
    fn whole(&self) -> &[String] {
        &self.0[..self.0.len().min(WHOLE_RUNS)]
    }

    /// Renders the next older row: whole for the newest [`WHOLE_RUNS`] runs, and by the start of
    /// what its tools were given and returned for any other.
    pub(crate) fn render(&mut self, row: &mut HistoryRow) {
        let Some(run) = &row.run else { return };
        if !self.0.contains(run) {
            self.0.push(run.clone());
        }
        if !self.whole().contains(run) {
            row.text.clone_from(&row.brief);
        }
    }
}

/// The tools that only look: what a later call with the same input gave says what there is now.
const LOOKS: [&str; 4] = ["read_file", "list_directory", "find_files", "search_files"];

/// What in the `whole` runs the same run looked up again, or wrote over whole: each row with the
/// places of those results in it. Within one run alone, so a run reads the same whatever comes
/// after it, and what is cached of it stays as it was. An edit does not count: it says only what it
/// changed of the file.
fn superseded(rows: &[HistoryRow], whole: &[String]) -> Vec<(usize, Vec<usize>)> {
    let mut found: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for run in whole {
        // Each result of the run with the call it answers, in order. A provider may give many
        // calls one id: a result is of the last one before it.
        let mut asked: HashMap<&str, (&str, &str)> = HashMap::new();
        let mut gave = Vec::new();
        let of_run = |(_, row): &(usize, &HistoryRow)| row.run.as_ref() == Some(run);
        for (at, row) in rows.iter().enumerate().filter(of_run) {
            for (place, part) in row.parts.iter().enumerate() {
                match part {
                    MessagePart::ToolCall { id, name, input } => {
                        asked.insert(id, (name, input));
                    }
                    MessagePart::ToolResult { id, text, is_error } => {
                        if let Some((name, input)) = asked.remove(id.as_str()) {
                            let says = !is_error && text != SAME;
                            gave.push((at, place, name, input, says));
                        }
                    }
                    MessagePart::Text(_) | MessagePart::Legacy { .. } => {}
                }
            }
        }
        // From the newest back, what is known by then of what is there now.
        let mut looked: HashSet<(&str, &str)> = HashSet::new();
        let mut written: HashSet<String> = HashSet::new();
        for (at, place, name, input, says) in gave.into_iter().rev() {
            if name == "write_file" && says {
                written.extend(path_of(input));
            }
            if !LOOKS.contains(&name) || !says {
                continue;
            }
            let over = name == "read_file" && path_of(input).is_some_and(|p| written.contains(&p));
            if !looked.insert((name, input)) || over {
                found.entry(at).or_default().push(place);
            }
        }
    }
    found.into_iter().collect()
}

/// The one file a call names.
fn path_of(input: &str) -> Option<String> {
    let input: serde_json::Value = serde_json::from_str(input).ok()?;
    if input.get("paths").is_some() {
        return None;
    }
    Some(input.get("path")?.as_str()?.to_owned())
}

/// Whether the conversation, as the next turn would be sent it, hardly fits any more a model that
/// reads `window` tokens and writes up to `output` of them. What is stored and not sent does not
/// count: a summary of it is paid for and shortens nothing.
pub async fn should_compact(
    db: &Database,
    ctx: &TenantCtx,
    thread: &ThreadId,
    window: u32,
    output: u32,
) -> Result<bool, StoreError> {
    let budget = compact_point(window, output);
    let context = build_context(&StoreHistory { db, ctx }, thread, budget).await?;
    Ok(context.dropped || context.tokens * 100 >= budget * DUE_PERCENT)
}
