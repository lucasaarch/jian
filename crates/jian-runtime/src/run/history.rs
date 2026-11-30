//! The messages of earlier turns, as the model is sent them.

use std::ops::Range;

use jian_llm::{Message as LlmMessage, Part, Role, TextBlock};
use jian_store::HistoryRow;

use super::loads::Replay;
use crate::in_run::{Session, push};

/// One message of the thread as the model reads it: the run's own agent as the assistant,
/// everyone else as the user, another agent marked by name.
pub(super) fn push_row(conversation: &mut Vec<LlmMessage>, row: &HistoryRow, me: &str) {
    if row.text.trim().is_empty() {
        return;
    }
    let (role, text) = match row.agent.as_deref() {
        Some(agent) if agent == me => (Role::Assistant, row.text.clone()),
        Some(agent) => (Role::User, format!("[agent {agent}] {}", row.text)),
        None => (Role::User, row.text.clone()),
    };
    push(conversation, role, vec![Part::Text(TextBlock::new(text))]);
}

/// The messages of earlier turns, those of `history` at `at`. Those a run wrote one after another
/// are one block: a provider that looks for what it has cached looks back a few blocks from a
/// mark, and a run of many steps would put the mark before it out of reach. What a run loaded is
/// shown again after all it wrote, so its block stays one.
pub(super) fn push_history(
    session: &mut Session,
    history: &[HistoryRow],
    at: Range<usize>,
    me: &str,
    replay: &Replay,
) {
    let mut last: Option<&HistoryRow> = None;
    for (at, row) in history.iter().enumerate().take(at.end).skip(at.start) {
        if !row.text.trim().is_empty() {
            let joins = row.run.is_some() && last.is_some_and(|last| last.run == row.run);
            last = Some(row);
            let block = session.conversation.last_mut();
            match block.and_then(|m| m.parts.last_mut()) {
                Some(Part::Text(block)) if joins => {
                    block.text.push_str("\n\n");
                    block.text.push_str(&row.text);
                }
                _ => push_row(&mut session.conversation, row, me),
            }
        }
        replay.after(at, session);
    }
}

/// How much of the history is read the same on the next turn: up to the run that is still whole
/// and will be cut by then.
pub(super) fn lasting(rows: &[HistoryRow]) -> usize {
    rows.iter()
        .find(|row| row.run.is_some() && row.text != row.brief)
        .and_then(|whole| rows.iter().position(|row| row.run == whole.run))
        .unwrap_or(rows.len())
}

/// Where the newest messages that are not the agent's begin: what this run answers.
pub(super) fn newest_turn(rows: &[HistoryRow], me: &str) -> usize {
    rows.iter()
        .rposition(|row| row.agent.as_deref() == Some(me))
        .map_or(0, |at| at + 1)
}

/// Marks the end of the history as a prefix to cache.
pub(super) fn mark_history(conversation: &mut [LlmMessage]) {
    if let Some(Part::Text(block)) = conversation.last_mut().and_then(|m| m.parts.last_mut()) {
        block.cache = true;
    }
}
