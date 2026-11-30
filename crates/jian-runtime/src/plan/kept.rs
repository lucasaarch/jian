//! What a run's plans have in hand: each step's result under its name, for later steps and later
//! plans of the same run. It belongs to the run that holds it and goes with it: nothing here is
//! shared between runs, so nothing can cross from one tenant to another.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use super::PlanError;
use super::Result;
use super::value::Val;

/// Bytes a run keeps. The oldest result goes when the newest needs its place.
pub(crate) const KEPT_BYTES: u64 = 16 * 1024 * 1024;
/// Calls the plans of one run may make in all.
pub(crate) const RUN_CALLS: u32 = 500;

/// The results a run keeps, and how many calls its plans have made.
#[derive(Default)]
pub(crate) struct Kept {
    entries: VecDeque<(Arc<str>, Val)>,
    bytes: u64,
    calls: u32,
}

impl Kept {
    /// Keeps `value` under `name`, in place of what it held.
    pub(crate) fn put(&mut self, name: &str, value: Val) -> Result<()> {
        let weight = value.weight();
        if weight > KEPT_BYTES {
            return Err(PlanError::Budget("16 MiB in what it keeps"));
        }
        if let Some(at) = self.entries.iter().position(|(known, _)| &**known == name)
            && let Some((_, old)) = self.entries.remove(at)
        {
            self.bytes = self.bytes.saturating_sub(old.weight());
        }
        while self.bytes + weight > KEPT_BYTES
            && let Some((_, old)) = self.entries.pop_front()
        {
            self.bytes = self.bytes.saturating_sub(old.weight());
        }
        self.bytes += weight;
        self.entries.push_back((Arc::from(name), value));
        Ok(())
    }

    /// Everything kept, by name.
    pub(crate) fn names(&self) -> BTreeMap<Arc<str>, Val> {
        self.entries.iter().cloned().collect()
    }

    #[cfg(test)]
    pub(crate) fn bytes(&self) -> u64 {
        self.bytes
    }

    pub(crate) fn calls_left(&self) -> u32 {
        RUN_CALLS.saturating_sub(self.calls)
    }

    pub(crate) fn called(&mut self) {
        self.calls = self.calls.saturating_add(1);
    }
}
