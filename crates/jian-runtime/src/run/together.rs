//! Reading calls of one step, side by side. They are awaited in the run's own task and never
//! spawned, so a run that is stopped drops them all.

use std::ops::Range;

use futures_util::future::join_all;
use jian_skills::RunSkills;
use jian_store::{Run, StoreError};

use super::Runner;
use super::calls::{Checked, Exec, said};
use super::step::Step;
use crate::in_run::Session;

/// The most calls made at once.
const AT_ONCE: usize = 8;

impl Runner<'_> {
    /// How many calls of `step` from `at` on may be made at once. Any other call is a barrier: what
    /// is before it has ended when it starts, and what is after it starts when it has ended.
    pub(super) fn together(&self, step: &Step, at: usize, session: &Session) -> usize {
        step.calls[at..]
            .iter()
            .zip(&step.too_big[at..])
            .take(AT_ONCE)
            .take_while(|(call, too_big)| {
                let unloaded =
                    session.catalog().hides(&call.name) && !session.had(&call.name, &step.calls);
                let tool = self.tools.get(&call.name);
                !**too_big && !unloaded && tool.is_some_and(|tool| tool.parallel())
            })
            .count()
    }

    /// Makes the calls `these` of `step` at once and gives what each came to, in their order. The
    /// guard rail and the quota are asked first, also in their order.
    pub(super) async fn side_by_side(
        &self,
        run: &Run,
        step: &Step,
        these: Range<usize>,
        skills: &RunSkills,
        session: &Session,
    ) -> Result<Vec<Exec>, StoreError> {
        let mut asked = Vec::with_capacity(these.len());
        for call in &step.calls[these] {
            if let Some(tool) = self.tools.get(&call.name) {
                let why = self
                    .refused(run, tool.as_ref(), &call.input, &session.guard)
                    .await?;
                asked.push((call, tool, why));
            }
        }
        let machine = asked.iter().any(|(_, tool, _)| tool.needs_machine());
        let made = join_all(asked.into_iter().map(|(call, tool, why)| async move {
            let checked = match why {
                Some(why) => Checked::Refused(why),
                None => self.made(run, tool.as_ref(), call, skills).await?,
            };
            self.used(run, tool.name(), step, session).await?;
            Ok::<_, StoreError>((tool, checked))
        }))
        .await;
        // Once, after all of them: the time is written as it is, and must only grow.
        if machine {
            self.machine_used(run).await?;
        }
        made.into_iter()
            .map(|one| one.map(|(tool, checked)| said(tool.as_ref(), checked, session)))
            .collect()
    }
}
