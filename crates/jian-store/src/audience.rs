//! Who hears the text an agent is writing, remembered between one piece of it and the next.
//!
//! Text comes twenty times a second, and who sees a thread is several reads. What is remembered
//! must never reach somebody who was just taken out, so it is worth nothing the moment who sees
//! what may be changing:
//!
//! - Whoever changes it holds a [`Changing`] from before the commit. While one is held nothing is
//!   remembered or handed out, and when it ends nothing from before it is.
//! - An audience read while a change went by is read again, not used.
//! - A change whose answer was never read (its caller went away in the middle of the commit) may
//!   still land, so nothing is remembered until it must have.
//!
//! So a change made by this process is in force by the time the call that made it returns. One
//! made by another process is not heard of here, and what is remembered lasts [`MAX_AGE`] at most.
//! A message, a run's state and everything else that is kept are announced to an audience read
//! there and then.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use crate::threads::ThreadId;
use crate::tokens::AccountId;
use crate::{Database, StoreError, TenantCtx, TenantId};

/// The longest an audience is remembered.
pub(crate) const MAX_AGE: Duration = Duration::from_millis(250);
/// How long nothing is remembered after a change that was let go of before it was answered. A
/// commit that was sent lands in milliseconds.
const UNANSWERED: Duration = Duration::from_secs(5);
/// How many threads' audiences a tenant has remembered before the old ones are let go of.
const MAX_THREADS: usize = 256;
/// How often an audience is read again because it was changing under the reading.
const READINGS: u32 = 3;

type Audience = Arc<[AccountId]>;

/// The changes of one tenant, or of them all.
#[derive(Default)]
struct Changes {
    /// How many go on now.
    going: u32,
    /// How many have begun or ended.
    version: u64,
    /// Nothing is remembered before this: see [`UNANSWERED`].
    not_before: Option<Instant>,
}

impl Changes {
    fn settled(&self) -> bool {
        self.going == 0 && self.not_before.is_none_or(|at| Instant::now() >= at)
    }
}

#[derive(Default)]
struct Tenant {
    changes: Changes,
    /// What was read, when, and as of which version of both kinds of changes.
    threads: HashMap<ThreadId, (Instant, Version, Audience)>,
}

/// How far the tenant's changes and those of every tenant had come.
type Version = (u64, u64);

#[derive(Default)]
struct State {
    tenants: HashMap<TenantId, Tenant>,
    /// What changes for every tenant at once, as an account does.
    everyone: Changes,
}

impl State {
    fn changes(&mut self, tenant: Option<&TenantId>) -> &mut Changes {
        match tenant {
            Some(tenant) => &mut self.tenants.entry(tenant.clone()).or_default().changes,
            None => &mut self.everyone,
        }
    }

    fn version(&self, tenant: &TenantId) -> Version {
        let own = self.tenants.get(tenant).map_or(0, |t| t.changes.version);
        (own, self.everyone.version)
    }
}

/// The audiences remembered, by tenant.
#[derive(Default)]
pub(crate) struct Audiences(Mutex<State>);

/// Who sees what is changing, until this is dropped.
pub(crate) struct Changing<'a> {
    audiences: &'a Audiences,
    tenant: Option<TenantId>,
    answered: bool,
}

impl Changing<'_> {
    /// The commit was answered: the change is in force.
    pub(crate) fn answered(mut self) {
        self.answered = true;
    }
}

impl Drop for Changing<'_> {
    fn drop(&mut self) {
        let mut state = self.audiences.lock();
        let changes = state.changes(self.tenant.as_ref());
        changes.going = changes.going.saturating_sub(1);
        changes.version += 1;
        if !self.answered {
            changes.not_before = Some(Instant::now() + UNANSWERED);
        }
    }
}

/// What is remembered of a thread.
enum Known {
    Audience(Audience),
    /// Nothing, as of this version.
    Nothing(Version),
}

impl Audiences {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Who sees the tenant's threads (every tenant's, with `None`) is about to change. Taken
    /// before the commit.
    pub(crate) fn changing(&self, tenant: Option<&TenantId>) -> Changing<'_> {
        let mut state = self.lock();
        let changes = state.changes(tenant);
        changes.going += 1;
        changes.version += 1;
        Changing {
            audiences: self,
            tenant: tenant.cloned(),
            answered: false,
        }
    }

    /// Forgets a deleted tenant.
    pub(crate) fn forget(&self, tenant: &TenantId) {
        self.lock().tenants.remove(tenant);
    }

    fn look(&self, tenant: &TenantId, thread: &ThreadId) -> Known {
        let state = self.lock();
        let version = state.version(tenant);
        match state
            .tenants
            .get(tenant)
            .and_then(|t| t.threads.get(thread))
        {
            Some((read, as_of, audience)) if *as_of == version && read.elapsed() < MAX_AGE => {
                Known::Audience(audience.clone())
            }
            _ => Known::Nothing(version),
        }
    }

    /// Remembers what was read since `version`. `false`: something changed meanwhile, and what was
    /// read may be from before it. While a change goes on nothing is remembered.
    fn keep(
        &self,
        tenant: &TenantId,
        thread: &ThreadId,
        version: Version,
        read: Instant,
        audience: &Audience,
    ) -> bool {
        let mut state = self.lock();
        if state.version(tenant) != version {
            return false;
        }
        let settled = state.everyone.settled();
        let kept = state.tenants.entry(tenant.clone()).or_default();
        if settled && kept.changes.settled() {
            if kept.threads.len() >= MAX_THREADS {
                kept.threads
                    .retain(|_, (read, ..)| read.elapsed() < MAX_AGE);
            }
            if kept.threads.len() < MAX_THREADS {
                let entry = (read, version, audience.clone());
                kept.threads.insert(thread.clone(), entry);
            }
        }
        true
    }
}

impl Database {
    /// Commits a change of who sees what, so that it is in force for the text being written too
    /// by the time this returns. `None` is a change for every tenant.
    pub(crate) async fn commit_audience(
        &self,
        tenant: Option<&TenantId>,
        action: &'static str,
        commit: impl Future<Output = Result<(), sqlx::Error>>,
    ) -> Result<(), StoreError> {
        let change = self.audiences.changing(tenant);
        commit.await.map_err(StoreError::query(action))?;
        change.answered();
        Ok(())
    }

    /// [`thread_audience`](Self::thread_audience) for the pieces of an answer being written, and
    /// nothing else: as of at most [`MAX_AGE`] ago, and never from before a change this process
    /// made. See the module's notes.
    pub async fn text_audience(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
    ) -> Result<Arc<[AccountId]>, StoreError> {
        for _ in 1..READINGS {
            let version = match self.audiences.look(ctx.id(), thread) {
                Known::Audience(audience) => return Ok(audience),
                Known::Nothing(version) => version,
            };
            // Its age counts from before the reading.
            let read = Instant::now();
            let audience: Audience = self.thread_audience(ctx, thread).await?.into();
            if self
                .audiences
                .keep(ctx.id(), thread, version, read, &audience)
            {
                return Ok(audience);
            }
        }
        Ok(self.thread_audience(ctx, thread).await?.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tenant() -> TenantId {
        TenantId::parse("alpha").unwrap()
    }

    fn thread() -> ThreadId {
        ThreadId::new("thr_one")
    }

    fn version(audiences: &Audiences) -> Option<Version> {
        match audiences.look(&tenant(), &thread()) {
            Known::Audience(_) => None,
            Known::Nothing(version) => Some(version),
        }
    }

    fn read(audiences: &Audiences, version: Version) -> bool {
        let people: Audience = vec![AccountId::new("acc_one")].into();
        audiences.keep(&tenant(), &thread(), version, Instant::now(), &people)
    }

    #[test]
    fn nothing_from_before_a_change_outlives_it_and_nothing_is_kept_while_it_lasts() {
        let audiences = Audiences::default();
        let before = version(&audiences).unwrap();
        assert!(read(&audiences, before));
        assert!(version(&audiences).is_none(), "it is remembered");

        let change = audiences.changing(Some(&tenant()));
        let during = version(&audiences).expect("it is forgotten as the change begins");
        assert!(read(&audiences, during));
        assert!(version(&audiences).is_some(), "kept while it was changing");
        change.answered();
        // What was read before or during it is told that it may be old.
        assert!(!read(&audiences, before) && !read(&audiences, during));
        let after = version(&audiences).unwrap();
        assert!(read(&audiences, after));
        assert!(version(&audiences).is_none());
    }

    #[test]
    fn a_change_nobody_heard_the_end_of_keeps_anything_from_being_remembered() {
        let audiences = Audiences::default();
        drop(audiences.changing(Some(&tenant())));
        let after = version(&audiences).unwrap();
        assert!(read(&audiences, after));
        assert!(version(&audiences).is_some());
    }

    #[test]
    fn what_is_remembered_of_one_tenant_is_not_another_ones() {
        let audiences = Audiences::default();
        assert!(read(&audiences, version(&audiences).unwrap()));
        let other = TenantId::parse("beta").unwrap();
        assert!(matches!(
            audiences.look(&other, &thread()),
            Known::Nothing(_)
        ));
        audiences.changing(Some(&other)).answered();
        assert!(version(&audiences).is_none(), "another tenant's change");
        // A change of every tenant's is each one's.
        audiences.changing(None).answered();
        assert!(version(&audiences).is_some());
    }
}
