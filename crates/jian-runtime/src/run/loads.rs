//! The tools loaded in earlier turns, shown again where they were.
//!
//! The history reaches the model as text, so the result that loaded a tool is not in it. It is put
//! back as a call and its answer, right after the run that made it, where every later turn puts it
//! too: what a provider has cached up to there stays as it was, and the tool is not sent in the
//! list that opens the request.

use std::collections::BTreeMap;

use jian_store::{HistoryRow, ToolLoad};

use crate::catalog::ToolCatalog;
use crate::in_run::Session;

/// Those of `loads` that the run has and hides now: an account that is gone, a server that is
/// down or a run that may only read leaves its tools out.
pub(super) fn kept(loads: Vec<ToolLoad>, catalog: &ToolCatalog) -> Vec<ToolLoad> {
    loads
        .into_iter()
        .filter(|load| catalog.hides(&load.name))
        .collect()
}

/// Where each load of the thread is shown again.
pub(super) struct Replay {
    /// Those made in a part of the thread that is not sent any more.
    before: Vec<String>,
    /// After which message: the one that loaded first there, and what was loaded.
    after: BTreeMap<usize, (i64, Vec<String>)>,
}

impl Replay {
    /// Where `loads`, in the order they were made, go in `history`.
    pub(super) fn of(history: &[HistoryRow], loads: &[ToolLoad]) -> Self {
        let mut replay = Self {
            before: Vec::new(),
            after: BTreeMap::new(),
        };
        for load in loads {
            let Some(made) = history.iter().position(|row| row.seq == load.seq) else {
                replay.before.push(load.name.clone());
                continue;
            };
            let run = &history[made].run;
            let last = history.iter().rposition(|row| row.run == *run);
            let at = if run.is_some() {
                last.unwrap_or(made)
            } else {
                made
            };
            let (_, names) = replay.after.entry(at).or_insert((load.seq, Vec::new()));
            names.push(load.name.clone());
        }
        replay
    }

    /// Shows what was loaded before the history that is sent.
    pub(super) fn open(&self, session: &mut Session) {
        session.reopen(&self.before);
    }

    /// Shows what was loaded by the run that ends at the message `at`.
    pub(super) fn after(&self, at: usize, session: &mut Session) {
        if let Some((seq, names)) = self.after.get(&at) {
            session.replay(&format!("load_{seq}"), names);
        }
    }
}
