//! What a plan's expressions may cost. Every evaluation goes through one meter, which counts work
//! and memory as they are asked for and refuses the next bit: nothing is made first and measured
//! after.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::value::{List, MAX_DEPTH, Map, Val};
use super::{PlanError, Result};

/// Small steps one plan's expressions may take.
pub(crate) const FUEL: u64 = 4_000_000;
/// Bytes they may ask for in all. What is dropped on the way is not given back, so this is also
/// the most they hold at once.
pub(crate) const BYTES: u64 = 32 * 1024 * 1024;
/// How long they may compute. It is the thread of other runs too, and the meter's steps are not
/// all alike.
pub(crate) const CPU: Duration = Duration::from_secs(2);
/// The longest text one may make.
pub(crate) const TEXT_BYTES: usize = 1024 * 1024;
/// The longest list or object.
pub(crate) const ITEMS: usize = 100_000;
/// Steps between two looks at the clock.
const CLOCK_EVERY: u64 = 1_024;
/// What a value takes in memory beside its text.
pub(crate) const NODE: u64 = 64;

pub(crate) struct Meter {
    fuel: u64,
    bytes: u64,
    cpu: Duration,
    started: Option<Instant>,
    next_look: u64,
}

impl Default for Meter {
    fn default() -> Self {
        Self::new(FUEL, BYTES, CPU)
    }
}

impl Meter {
    pub(crate) fn new(fuel: u64, bytes: u64, cpu: Duration) -> Self {
        Self {
            fuel,
            bytes,
            cpu,
            started: None,
            next_look: fuel.saturating_sub(CLOCK_EVERY),
        }
    }

    /// Runs one evaluation on the clock: only computing counts, never the wait for a call.
    pub(crate) fn timed<T>(&mut self, work: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        let started = Instant::now();
        self.started = Some(started);
        let result = work(self);
        self.started = None;
        self.cpu = self.cpu.saturating_sub(started.elapsed());
        result
    }

    pub(crate) fn tick(&mut self, steps: u64) -> Result<()> {
        self.fuel = match self.fuel.checked_sub(steps) {
            Some(left) => left,
            None => return Err(PlanError::Budget("work in its expressions")),
        };
        if self.fuel <= self.next_look {
            self.look()?;
        }
        Ok(())
    }

    /// Looks at the clock now: before and after something a step count says little about.
    pub(crate) fn look(&mut self) -> Result<()> {
        self.next_look = self.fuel.saturating_sub(CLOCK_EVERY);
        match self.started {
            Some(at) if at.elapsed() > self.cpu => Err(PlanError::Budget("computing time")),
            _ => Ok(()),
        }
    }

    pub(crate) fn alloc(&mut self, bytes: u64) -> Result<()> {
        match self.bytes.checked_sub(bytes) {
            Some(left) => self.bytes = left,
            None => return Err(PlanError::Budget("memory")),
        }
        self.tick(bytes / 64 + 1)
    }

    /// Asks for a text of `len` bytes before it is made.
    pub(crate) fn ask_text(&mut self, len: usize) -> Result<()> {
        if len > TEXT_BYTES {
            return Err(PlanError::Budget("1 MiB in one text"));
        }
        self.alloc(len as u64)
    }

    /// Asks for room for `len` values before they are made.
    pub(crate) fn ask_items(&mut self, len: usize) -> Result<()> {
        if len > ITEMS {
            return Err(PlanError::Budget("100,000 items in one list"));
        }
        self.alloc(NODE * (len as u64 + 1))
    }

    pub(crate) fn text(&mut self, text: &str) -> Result<Val> {
        self.ask_text(text.len())?;
        Ok(Val::Str(Arc::from(text)))
    }

    pub(crate) fn list(&mut self, items: Vec<Val>) -> Result<Val> {
        self.ask_items(items.len())?;
        let list = List::new(items);
        if list.depth > MAX_DEPTH {
            return Err(PlanError::Budget("nesting"));
        }
        Ok(Val::List(Arc::new(list)))
    }

    pub(crate) fn map(&mut self, entries: BTreeMap<Arc<str>, Val>) -> Result<Val> {
        self.ask_items(entries.len())?;
        let map = Map::new(entries);
        if map.depth > MAX_DEPTH {
            return Err(PlanError::Budget("nesting"));
        }
        Ok(Val::Map(Arc::new(map)))
    }
}
