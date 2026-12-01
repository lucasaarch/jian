//! Which agents are at work in this process, and what a run left for the person once it ended, for
//! whoever hosts the gateway: the desktop app says the first in its menu, keeps the computer from
//! sleeping meanwhile, and notifies of the second.

use std::collections::HashMap;

use jian_store::{AgentId, TenantId};
use tokio::sync::{broadcast, watch};

/// How many ends are kept for a host that is slow to hear of them.
const KEPT_ENDS: usize = 64;

type Runs = HashMap<(TenantId, AgentId), usize>;

/// The agents at work, and how many runs each has going. Clones tell of the same ones.
#[derive(Clone, Debug)]
pub struct Working {
    runs: watch::Sender<Runs>,
    ends: broadcast::Sender<Ended>,
}

impl Default for Working {
    fn default() -> Self {
        Self {
            runs: watch::Sender::default(),
            ends: broadcast::Sender::new(KEPT_ENDS),
        }
    }
}

/// What a run left for the person when it ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ended {
    /// The agent's id.
    pub agent: String,
    /// What the agent is called.
    pub name: String,
    /// The conversation.
    pub thread: String,
    /// What it left there.
    pub left: Left,
}

/// What there is to know of a run that ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Left {
    /// What it said last, in Markdown.
    Said(String),
    /// The question it waits for the answer to.
    Asked(String),
    /// Why it could not go on.
    Failed(String),
}

impl Working {
    /// What changes as agents begin and stop.
    #[must_use]
    pub fn watch(&self) -> WorkingWatch {
        WorkingWatch(self.runs.subscribe())
    }

    /// What runs leave for the person, from now on.
    #[must_use]
    pub fn ends(&self) -> EndedWatch {
        EndedWatch(self.ends.subscribe())
    }

    /// Whether anybody would hear of an end: without them nothing is read to tell it.
    pub(crate) fn heard(&self) -> bool {
        self.ends.receiver_count() > 0
    }

    pub(crate) fn ended(&self, ended: Ended) {
        // Nobody hears it any more.
        let _ = self.ends.send(ended);
    }

    /// `agent` has one more run going, until what this gives is dropped: however the run ends, a
    /// panic included.
    pub(crate) fn begin(&self, tenant: &TenantId, agent: &AgentId) -> AtWork {
        let who = (tenant.clone(), agent.clone());
        self.runs
            .send_modify(|runs| *runs.entry(who.clone()).or_default() += 1);
        AtWork {
            runs: self.runs.clone(),
            who,
        }
    }
}

/// Hears of it when agents begin and stop.
#[derive(Debug)]
pub struct WorkingWatch(watch::Receiver<Runs>);

impl WorkingWatch {
    /// How many agents are at work. An agent and its subagents are one.
    #[must_use]
    pub fn agents(&mut self) -> usize {
        self.0.borrow_and_update().len()
    }

    /// Waits for one to begin or stop. False when there is no gateway to hear of any more.
    pub async fn changed(&mut self) -> bool {
        self.0.changed().await.is_ok()
    }
}

/// Hears what runs leave for the person.
#[derive(Debug)]
pub struct EndedWatch(broadcast::Receiver<Ended>);

impl EndedWatch {
    /// The next one. `None` when there is no gateway to hear of any more.
    pub async fn next(&mut self) -> Option<Ended> {
        loop {
            match self.0.recv().await {
                Ok(ended) => return Some(ended),
                Err(broadcast::error::RecvError::Lagged(_)) => {}
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    }
}

/// A run that is going.
pub(crate) struct AtWork {
    runs: watch::Sender<Runs>,
    who: (TenantId, AgentId),
}

impl Drop for AtWork {
    fn drop(&mut self) {
        self.runs.send_modify(|runs| {
            if let Some(going) = runs.get_mut(&self.who) {
                *going -= 1;
                if *going == 0 {
                    runs.remove(&self.who);
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_agent_is_at_work_until_the_last_of_its_runs_ends() {
        let working = Working::default();
        let mut watch = working.watch();
        let tenant = TenantId::self_hosted();
        let (ada, bo) = (AgentId::new("ada"), AgentId::new("bo"));
        assert_eq!(watch.agents(), 0);

        let first = working.clone().begin(&tenant, &ada);
        assert!(watch.changed().await);
        let subagent = working.begin(&tenant, &ada);
        let other = working.begin(&tenant, &bo);
        assert_eq!(watch.agents(), 2);

        drop(first);
        drop(other);
        assert_eq!(watch.agents(), 1);
        let crashed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
            let _going = subagent;
            std::panic::resume_unwind(Box::new(()));
        }));
        assert!(crashed.is_err());
        assert_eq!(watch.agents(), 0);

        drop(working);
        assert!(!watch.changed().await);
    }
}
