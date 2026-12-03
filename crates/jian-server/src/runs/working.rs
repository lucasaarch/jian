//! Which agents are at work in this process, for whoever hosts the gateway. What a run left for the
//! person goes to the panel as a `run.left` delta instead.

use std::collections::HashMap;

use jian_store::{AgentId, TenantId};
use tokio::sync::watch;

type Runs = HashMap<(TenantId, AgentId), usize>;

/// The agents at work, and how many runs each has going. Clones tell of the same ones.
#[derive(Clone, Debug, Default)]
pub struct Working {
    runs: watch::Sender<Runs>,
}

impl Working {
    /// What changes as agents begin and stop.
    #[must_use]
    pub fn watch(&self) -> WorkingWatch {
        WorkingWatch(self.runs.subscribe())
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
