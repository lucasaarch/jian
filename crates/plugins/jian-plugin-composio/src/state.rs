//! Account-scoped session and catalog state. The latest successful listing is published whole.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use futures_util::lock::Mutex as AsyncMutex;
use jian_plugin_api::{AccountContext, PluginError, Secret};

use crate::account::{Config, valid_key};
use crate::api::{self, Host};
use crate::catalog::{self, Entry};
use crate::error::Error;
use crate::mcp::Session;

const CATALOG_TTL: Duration = Duration::from_secs(300);
const RETRY_AFTER: Duration = Duration::from_secs(30);

pub(crate) struct Catalog {
    pub(crate) session: Arc<Session>,
    pub(crate) entries: Vec<Entry>,
    generation: String,
    refreshed: Instant,
}

impl Catalog {
    pub(crate) fn fresh(&self) -> bool {
        self.refreshed.elapsed() < CATALOG_TTL
    }
}

struct Failure {
    generation: String,
    at: Instant,
    error: Error,
}

#[derive(Default)]
struct Status {
    ready: Option<Arc<Catalog>>,
    failed: Option<Failure>,
}

#[derive(Default)]
pub(crate) struct AccountState {
    // Calls use their own snapshot, so a slow provider action cannot hold up a listing.
    refresh: AsyncMutex<()>,
    status: Mutex<Status>,
}

pub(crate) fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl AccountState {
    pub(crate) fn catalog(&self, config: &Config) -> Option<Arc<Catalog>> {
        let status = locked(&self.status);
        if status
            .failed
            .as_ref()
            .is_some_and(|failure| failure.generation == config.generation)
        {
            return None;
        }
        status.ready_for(config)
    }

    pub(crate) fn last_problem(&self, config: &Config) -> Option<String> {
        locked(&self.status)
            .failed
            .as_ref()
            .filter(|failure| failure.generation == config.generation)
            .map(|failure| failure.error.to_string())
    }

    pub(crate) async fn prepare(
        &self,
        ctx: &AccountContext<'_>,
        config: Config,
        recheck: bool,
    ) -> Result<(), Error> {
        let requested = Instant::now();
        let _listing = self.refresh.lock().await;
        let reusable = self.catalog(&config);
        if reusable
            .as_ref()
            .is_some_and(|catalog| catalog.refreshed >= requested || (!recheck && catalog.fresh()))
        {
            return Ok(());
        }
        if let Some(failure) = locked(&self.status).failed.as_ref()
            && failure.generation == config.generation
            && (failure.at >= requested
                || (!recheck
                    && !matches!(failure.error, Error::Expired)
                    && failure.at.elapsed() < RETRY_AFTER))
        {
            return Err(failure.error);
        }

        let reusable = locked(&self.status).ready_for(&config);
        let mut attempt = Attempt {
            state: self,
            generation: &config.generation,
            complete: false,
        };
        let result = refresh(ctx, &config, reusable.as_deref())
            .await
            .map(|catalog| {
                let mut status = locked(&self.status);
                status.ready = Some(Arc::new(catalog));
                status.failed = None;
            });
        if let Err(error) = result {
            self.fail(&config.generation, error);
        }
        attempt.complete = true;
        result
    }

    pub(crate) fn invalidate(&self, catalog: &Catalog, error: Error) {
        let mut status = locked(&self.status);
        if status.ready.as_ref().is_some_and(|ready| {
            ready.generation == catalog.generation && Arc::ptr_eq(&ready.session, &catalog.session)
        }) {
            status.fail(&catalog.generation, error);
        }
    }

    fn fail(&self, generation: &str, error: Error) {
        locked(&self.status).fail(generation, error);
    }
}

impl Status {
    fn ready_for(&self, config: &Config) -> Option<Arc<Catalog>> {
        self.ready
            .as_ref()
            .filter(|catalog| catalog.generation == config.generation)
            .cloned()
    }

    fn fail(&mut self, generation: &str, error: Error) {
        // A transient listing failure hides its tools. Keeping the hosted session lets the
        // next attempt reuse it without creating another server-side session during downtime.
        if matches!(error, Error::Expired | Error::Auth)
            && self
                .ready
                .as_ref()
                .is_some_and(|catalog| catalog.generation == generation)
        {
            self.ready = None;
        }
        self.failed = Some(Failure {
            generation: generation.to_owned(),
            at: Instant::now(),
            error,
        });
    }
}

/// The host can cancel preparation by dropping its future at the deadline. A cancelled
/// refresh also clears this generation's readiness and gives subsequent runs a retry delay.
struct Attempt<'a> {
    state: &'a AccountState,
    generation: &'a str,
    complete: bool,
}

impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        if !self.complete {
            self.state.fail(self.generation, Error::Timeout);
        }
    }
}

pub(crate) async fn project_key(ctx: &AccountContext<'_>) -> Result<Secret, Error> {
    let key = ctx.secret().await.map_err(|error| match error {
        PluginError::NoSecret => Error::Key,
        _ => Error::Vault,
    })?;
    if !valid_key(key.expose()) {
        return Err(Error::Key);
    }
    Ok(key)
}

async fn refresh(
    ctx: &AccountContext<'_>,
    config: &Config,
    before: Option<&Catalog>,
) -> Result<Catalog, Error> {
    let key = project_key(ctx).await?;
    let host = Host::Runtime(ctx);
    let (session, entries) =
        if let Some(before) = before.filter(|catalog| catalog.session.matches(&key)) {
            match catalog::list(host, &key, &before.session).await {
                Ok(entries) => (Arc::clone(&before.session), entries),
                Err(Error::Expired) => discover(host, config, &key).await?,
                Err(error) => return Err(error),
            }
        } else {
            discover(host, config, &key).await?
        };
    Ok(Catalog {
        session,
        entries,
        generation: config.generation.clone(),
        refreshed: Instant::now(),
    })
}

pub(crate) async fn discover(
    host: Host<'_>,
    config: &Config,
    key: &Secret,
) -> Result<(Arc<Session>, Vec<Entry>), Error> {
    let endpoint = api::create(host, &config.user_id, key).await?;
    let session = Arc::new(Session::initialize(host, key, endpoint).await?);
    let entries = catalog::list(host, key, &session).await?;
    Ok((session, entries))
}
