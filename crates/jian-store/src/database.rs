use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use sqlx::postgres::PgPoolOptions;
use sqlx::{Connection as _, PgPool};
use tokio::sync::broadcast;

use crate::audience::Audiences;
#[cfg(feature = "embedded")]
use crate::embedded::{EmbeddedConfig, EmbeddedPostgres};
use crate::gate::{TenantGate, TenantLimits};
use crate::schema_version::VerifiedTenants;
use crate::secrets::{DekCache, MasterKeys};
use crate::{BlobStore, Migrations, NoObserver, StoreError, ThreadObserver};

/// The longest a caller waits for a connection from the pool, and so for the first `SELECT 1`.
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(5);

/// The longest [`DatabaseHealth::is_up`] waits for an answer before saying no.
const HEALTH_TIMEOUT: Duration = Duration::from_secs(2);

/// The pool. Two gateways on one server (an update that rolls over) stay well under the 100
/// connections Postgres takes by default.
pub(crate) const MAX_CONNECTIONS: u32 = 32;

/// How many of them one tenant may hold at once. More than the jobs a gateway runs at a time: each
/// can be holding one through a call to someone else (a sign-in being refreshed under its lock),
/// and the people of the tenant are served meanwhile. The rest is the other tenants'.
pub(crate) const TENANT_CONNECTIONS: usize = 24;

/// How many asked-for stops a run may be behind in hearing of. One that is further behind looks at
/// its own row instead, so this bounds memory and loses nothing.
const STOPS_HELD: usize = 64;

/// How long a connection may have sat in the pool and still be used without asking the server
/// whether it is there. Asking costs a round trip per transaction, and a run opens many in a row.
const TRUSTED_IDLE: Duration = Duration::from_secs(30);

/// How many connections stay open through a quiet time, so the first message after it does not
/// wait for a login and a new backend.
const MIN_CONNECTIONS: u32 = 2;

/// How many tenant migrations may hold a connection at once. Well below the pool, which also has
/// the one the migration lock holds for the whole run and what `/health` and the startup path
/// take: past a few, migrations only compete for the same disk.
pub(crate) const MAX_MIGRATION_CONNECTIONS: usize = 8;

/// A connection URL. It carries the password, so it prints as a placeholder: logging or
/// `{:?}`-ing one is safe, and only [`expose`](DatabaseUrl::expose) shows the text.
#[derive(Clone)]
pub struct DatabaseUrl(String);

impl DatabaseUrl {
    /// Wraps a `postgres://` URL.
    pub fn new(url: impl Into<String>) -> Self {
        Self(url.into())
    }

    /// The URL itself, password included. Pass it to a driver; never log it.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for DatabaseUrl {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("DatabaseUrl(<redacted>)")
    }
}

/// Which Postgres to use.
#[derive(Debug)]
pub enum DatabaseSource {
    /// One that already runs, at this URL. Jian does not start, stop or upgrade it.
    External(DatabaseUrl),
    /// The one inside Jian's data directory, started here and stopped by [`Database::close`].
    #[cfg(feature = "embedded")]
    Embedded(EmbeddedConfig),
}

/// An open database: a pool that has answered `SELECT 1`, and the embedded server behind it when
/// there is one.
pub struct Database {
    pub(crate) pool: PgPool,
    pub(crate) migrations: Migrations,
    pub(crate) verified: VerifiedTenants,
    pub(crate) master_keys: Option<Arc<dyn MasterKeys>>,
    pub(crate) deks: DekCache,
    pub(crate) observer: Arc<dyn ThreadObserver>,
    pub(crate) blobs: Option<Arc<dyn BlobStore>>,
    pub(crate) limits: TenantLimits,
    pub(crate) gate: TenantGate,
    pub(crate) audiences: Audiences,
    pub(crate) artifact_links: bool,
    /// The ids of the runs a stop was asked for, as this process hears of them.
    pub(crate) stops: broadcast::Sender<String>,
    #[cfg(feature = "embedded")]
    embedded: Option<EmbeddedPostgres>,
}

impl Database {
    /// Starts the embedded server if asked, opens the pool and checks that the server answers.
    /// When it does not, an embedded server started here is stopped again before the error is
    /// returned, so a failed boot leaves nothing running.
    pub async fn open(source: DatabaseSource) -> Result<Self, StoreError> {
        #[cfg(feature = "embedded")]
        let (embedded, url) = match source {
            DatabaseSource::External(url) => (None, url),
            DatabaseSource::Embedded(config) => {
                let server = EmbeddedPostgres::start(&config).await?;
                let url = server.url().clone();
                (Some(server), url)
            }
        };
        #[cfg(not(feature = "embedded"))]
        let DatabaseSource::External(url) = source;
        match connect(&url).await {
            Ok(pool) => Ok(Self {
                pool,
                migrations: Migrations::embedded(),
                verified: VerifiedTenants::default(),
                master_keys: None,
                deks: DekCache::default(),
                observer: Arc::new(NoObserver),
                blobs: None,
                limits: TenantLimits::default(),
                gate: TenantGate::default(),
                audiences: Audiences::default(),
                artifact_links: false,
                stops: broadcast::Sender::new(STOPS_HELD),
                #[cfg(feature = "embedded")]
                embedded,
            }),
            Err(error) => {
                #[cfg(feature = "embedded")]
                if let Some(server) = embedded
                    && let Err(stop_error) = server.stop().await
                {
                    tracing::warn!(error = %stop_error, "embedded Postgres did not stop");
                }
                Err(error)
            }
        }
    }

    /// Uses these migrations instead of the ones embedded in the binary. For tests.
    #[must_use]
    pub fn with_migrations(mut self, migrations: Migrations) -> Self {
        self.migrations = migrations;
        self.verified.clear();
        self
    }

    /// Where the bytes of project files are kept. Without it a file cannot be added or read
    /// ([`StoreError::NoFileStorage`]); everything else works.
    #[must_use]
    pub fn with_blobs(mut self, blobs: Arc<dyn BlobStore>) -> Self {
        self.blobs = Some(blobs);
        self
    }

    /// Runs tenants under these limits instead of the defaults. For tests.
    #[must_use]
    pub fn with_tenant_limits(mut self, limits: TenantLimits) -> Self {
        self.limits = limits;
        self
    }

    /// Whether an artifact has a link: on for a server (and the Cloud), where a link can be opened
    /// from outside; off for the desktop app, which embeds the store for one computer and has
    /// nowhere a link could lead. Off, no artifact gets a token and none can be made `external`.
    #[must_use]
    pub fn with_artifact_links(mut self, on: bool) -> Self {
        self.artifact_links = on;
        self
    }

    /// A cheap handle that answers whether the database responds, for the health endpoint.
    pub fn health(&self) -> DatabaseHealth {
        DatabaseHealth {
            pool: self.pool.clone(),
        }
    }

    /// Closes the pool, waiting for its connections to end, and only then stops the embedded
    /// server. In that order: stopping the server first would cut the connections off.
    pub async fn close(self) -> Result<(), StoreError> {
        self.pool.close().await;
        #[cfg(feature = "embedded")]
        if let Some(server) = self.embedded {
            return server.stop().await;
        }
        Ok(())
    }
}

/// Whether the database responds right now.
#[derive(Clone)]
pub struct DatabaseHealth {
    pool: PgPool,
}

impl DatabaseHealth {
    /// Runs `SELECT 1`, bounded by a short timeout. `false` for any failure; the reason is not
    /// exposed, because the answer goes to whoever calls `/health`.
    pub async fn is_up(&self) -> bool {
        tokio::time::timeout(HEALTH_TIMEOUT, ping(&self.pool))
            .await
            .is_ok_and(|ping| ping.is_ok())
    }
}

async fn connect(url: &DatabaseUrl) -> Result<PgPool, StoreError> {
    let pool = PgPoolOptions::new()
        .max_connections(MAX_CONNECTIONS)
        .min_connections(MIN_CONNECTIONS)
        .test_before_acquire(false)
        .before_acquire(|connection, meta| {
            Box::pin(async move {
                if meta.idle_for >= TRUSTED_IDLE {
                    connection.ping().await?;
                }
                Ok(true)
            })
        })
        .acquire_timeout(ACQUIRE_TIMEOUT)
        .connect(url.expose())
        .await
        .map_err(StoreError::Connect)?;
    ping(&pool).await.map_err(StoreError::Connect)?;
    Ok(pool)
}

async fn ping(pool: &PgPool) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1").execute(pool).await.map(drop)
}
