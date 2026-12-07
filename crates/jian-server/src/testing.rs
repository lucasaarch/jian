//! A real gateway in this process (embedded Postgres, the real router on loopback) and the
//! clients that talk to it: raw sockets for both protocols, and the real worker.

// Helpers here are not `#[test]` functions, so clippy's tests-may-unwrap does not reach them.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    missing_docs,
    clippy::missing_const_for_fn,
    reason = "a test harness, built only with the `test-support` feature; its names say what they do"
)]

mod clients;
mod fakes;

pub use clients::*;
pub use fakes::*;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::{
    AppState, JobRunner, ManualClock, MemoryEventBus, MemoryRateLimiter, NoRunQueue, RateLimiter,
    Settings, SlotKeeper,
};
use jian_store::{Database, DatabaseSource, DatabaseUrl, SlotOptions, TenantCtx, TenantId};
use tokio::net::TcpStream;
use tokio::task::JoinHandle;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use tokio_util::sync::CancellationToken;

/// Where a test's databases and blobs go: the target folder Cargo gives a test, or the system's
/// temporary folder when the runner does not set it.
fn scratch() -> String {
    std::env::var("CARGO_TARGET_TMPDIR")
        .unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned())
}

/// Long enough for a loaded CI machine, short enough that a hang fails fast.
pub const WAIT: Duration = Duration::from_secs(15);

/// The plugins a gateway of these tests has unless a test brings its own.
pub fn no_plugins() -> jian_plugin_api::PluginRegistry {
    jian_plugin_api::PluginRegistry::new()
}

fn default_plugins() -> crate::Plugins {
    crate::Plugins::new(no_plugins())
}

pub type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

pub struct Gateway {
    pub addr: SocketAddr,
    pub db: Arc<Database>,
    pub state: AppState,
    pub clock: Arc<ManualClock>,
    pub url: DatabaseUrl,
    /// Where the bytes of project files land.
    pub blobs: std::path::PathBuf,
    stop: CancellationToken,
    server: JoinHandle<()>,
    keeper: Option<SlotKeeper>,
    /// Only the gateway that made the database has it to delete.
    home: Option<jian_testkit::TestDatabase>,
}

struct ServeOptions {
    db: Arc<Database>,
    url: DatabaseUrl,
    settings: Settings,
    slots: SlotOptions,
    home: Option<jian_testkit::TestDatabase>,
    llm: crate::LlmAccess,
    plugins: crate::Plugins,
    limiter: Option<Arc<dyn RateLimiter>>,
}

impl Gateway {
    /// A gateway on a database of its own (a copy in the run's shared server), with the default
    /// lease timing: the one instance, with every slot.
    pub async fn start(settings: Settings) -> Self {
        Self::start_with(settings, SlotOptions::default()).await
    }

    pub async fn start_with(settings: Settings, slots: SlotOptions) -> Self {
        Self::start_with_llm(settings, slots, no_network()).await
    }

    /// As `start_with`, reaching providers the way `llm` says (a test's fake servers).
    pub async fn start_with_llm(
        settings: Settings,
        slots: SlotOptions,
        llm: crate::LlmAccess,
    ) -> Self {
        Self::start_with_llm_and_limiter(settings, slots, llm, None).await
    }

    /// As `start_with`, with a test-provided limiter for controlling an authentication boundary.
    pub async fn start_with_rate_limiter(
        settings: Settings,
        slots: SlotOptions,
        limiter: Arc<dyn RateLimiter>,
    ) -> Self {
        Self::start_with_llm_and_limiter(settings, slots, no_network(), Some(limiter)).await
    }

    async fn start_with_llm_and_limiter(
        settings: Settings,
        slots: SlotOptions,
        llm: crate::LlmAccess,
        limiter: Option<Arc<dyn RateLimiter>>,
    ) -> Self {
        let home = jian_testkit::TestDatabase::create(&scratch()).await;
        let url = home.url.clone();
        let blobs = home.dir.path().join("blobs");
        let db = Database::open(DatabaseSource::External(url.clone()))
            .await
            .unwrap()
            // So `TwoTenants::seed` can store a secret in this database.
            .with_master_keys(jian_testkit::master_keys())
            // As a server, where every artifact has a link.
            .with_artifact_links(true)
            .with_blobs(Arc::new(jian_store::DiskBlobs::new(blobs.clone())));
        db.migrate().await.unwrap();
        let mut gateway = Self::serve(ServeOptions {
            db: Arc::new(db),
            url,
            settings,
            slots,
            home: Some(home),
            llm,
            plugins: default_plugins(),
            limiter,
        })
        .await;
        gateway.blobs = blobs;
        gateway
    }

    /// As `start`, with these plugins in place of the built-in ones.
    pub async fn start_with_plugins(
        settings: Settings,
        registry: jian_plugin_api::PluginRegistry,
    ) -> Self {
        Self::start_with_plugin_set(settings, crate::Plugins::new(registry)).await
    }

    /// As `start_with_plugins`, with the set built by the test (a relay to call, an edition).
    pub async fn start_with_plugin_set(settings: Settings, plugins: crate::Plugins) -> Self {
        let home = jian_testkit::TestDatabase::create(&scratch()).await;
        let url = home.url.clone();
        let blobs = home.dir.path().join("blobs");
        let db = Database::open(DatabaseSource::External(url.clone()))
            .await
            .unwrap()
            .with_master_keys(jian_testkit::master_keys())
            .with_artifact_links(true)
            .with_blobs(Arc::new(jian_store::DiskBlobs::new(blobs.clone())));
        db.migrate().await.unwrap();
        let mut gateway = Self::serve(ServeOptions {
            db: Arc::new(db),
            url,
            settings,
            slots: SlotOptions::default(),
            home: Some(home),
            llm: no_network(),
            plugins,
            limiter: None,
        })
        .await;
        gateway.blobs = blobs;
        gateway
    }

    /// A second gateway on the same database, as another replica would be: its own pool, its own
    /// listener, its own slot keeper.
    pub async fn join(&self, settings: Settings, slots: SlotOptions) -> Self {
        let db = Database::open(DatabaseSource::External(self.url.clone()))
            .await
            .unwrap()
            .with_artifact_links(true)
            .with_blobs(Arc::new(jian_store::DiskBlobs::new(self.blobs.clone())));
        let mut gateway = Self::serve(ServeOptions {
            db: Arc::new(db),
            url: self.url.clone(),
            settings,
            slots,
            home: None,
            llm: no_network(),
            plugins: default_plugins(),
            limiter: None,
        })
        .await;
        gateway.blobs.clone_from(&self.blobs);
        gateway
    }

    async fn serve(options: ServeOptions) -> Self {
        let ServeOptions {
            db,
            url,
            settings,
            slots,
            home,
            llm,
            plugins,
            limiter,
        } = options;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let keeper = SlotKeeper::start(db.clone(), slots, format!("http://{addr}"))
            .await
            .unwrap();

        let clock = Arc::new(ManualClock::default());
        let stop = CancellationToken::new();
        let state = AppState {
            db: db.clone(),
            instance: keeper.instance().clone(),
            hub: crate::MachineHub::new(),
            events: Arc::new(MemoryEventBus::new()),
            limiter: limiter.unwrap_or_else(|| Arc::new(MemoryRateLimiter::new(clock.clone()))),
            slots: keeper.ownership(),
            shutdown: stop.clone(),
            settings,
            llm,
            catalog: Arc::new(jian_skills::Catalog::core()),
            renderer: None,
            plugins,
            channels: crate::ChannelHub::new(
                db.clone(),
                keeper.ownership(),
                stop.clone(),
                jian_channel_api::Backoff::DEFAULT,
                jian_channel_api::ChannelRegistry::new(),
            ),
        };
        let app = crate::router(state.clone()).into_make_service_with_connect_info::<SocketAddr>();
        let ending = stop.clone();
        let server = tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async move { ending.cancelled().await })
                .await
                .unwrap();
        });
        Self {
            addr,
            db,
            state,
            clock,
            url,
            blobs: std::path::PathBuf::new(),
            stop,
            server,
            keeper: Some(keeper),
            home,
        }
    }

    /// Starts the job runner of this gateway, with short intervals so a test waits for conditions
    /// and not for the production pace.
    pub async fn run_jobs(&self, registry: crate::JobRegistry) -> crate::JobRunner {
        let options = crate::JobOptions {
            poll_every: Duration::from_millis(40),
            retry: jian_store::RetryPolicy {
                base: Duration::from_millis(30),
                cap: Duration::from_millis(30),
            },
            ..crate::JobOptions::default()
        };
        crate::JobRunner::start(
            self.db.clone(),
            self.keeper.as_ref().unwrap().instance().clone(),
            self.state.slots.clone(),
            registry,
            options,
        )
        .await
    }

    /// What this gateway serves.
    pub fn slots(&self) -> crate::SlotOwnership {
        self.state.slots.clone()
    }

    /// The instance whose leases the gateway holds, for tests that claim its queued jobs.
    pub fn instance(&self) -> &jian_store::InstanceId {
        self.keeper.as_ref().unwrap().instance()
    }

    /// The first half of a SIGTERM drain: stops serving, so every socket is told to reconnect.
    pub async fn begin_drain(&mut self) {
        self.keeper.as_mut().unwrap().begin_drain().await;
    }

    /// The second half: lets go of the leases.
    pub async fn finish_drain(&mut self) -> crate::DrainReport {
        let keeper = self.keeper.take().unwrap();
        keeper.finish_drain(&NoRunQueue).await.unwrap()
    }

    /// What a crash looks like to the others: nothing more is renewed and nothing is released.
    pub fn crash(&mut self) {
        self.keeper = None;
    }

    /// The URL a worker is given.
    pub fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    /// Creates a tenant with an owner token of its own and returns the token and the context.
    pub async fn tenant(&self, name: &str) -> (String, TenantCtx) {
        let id = TenantId::parse(name).unwrap();
        self.db.create_tenant(&id).await.unwrap();
        let ctx = self.db.tenant(id).await.unwrap();
        let token = format!("owner-token-of-{name}-{}", "x".repeat(32));
        self.db.set_owner_token(&ctx, &token).await.unwrap();
        (token, ctx)
    }

    pub async fn stop(mut self) {
        if let Some(mut keeper) = self.keeper.take() {
            keeper.begin_drain().await;
            keeper.finish_drain(&NoRunQueue).await.unwrap();
        }
        self.stop.cancel();
        tokio::time::timeout(WAIT, self.server)
            .await
            .expect("the server stops")
            .unwrap();
        drop(self.state);
        let mut db = self.db;
        for _ in 0..100 {
            match Arc::try_unwrap(db) {
                Ok(db) => {
                    db.close().await.unwrap();
                    break;
                }
                Err(shared) => db = shared,
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        if let Some(home) = self.home {
            home.remove().await;
        }
    }
}

/// A gateway with two tenants seeded in its database.
pub async fn start(settings: Settings) -> (Gateway, jian_testkit::TwoTenants) {
    let gateway = Gateway::start(settings).await;
    let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
    (gateway, tenants)
}

/// A connector account made as a relay connect would have made it: the plugin's own settings
/// (with the `externalId` its deliveries are matched by) and, when there is one, its vault
/// secret.
pub async fn seed_account(
    gateway: &Gateway,
    side: &jian_testkit::Side,
    (plugin, kind, name): (&str, &str, &str),
    config: serde_json::Value,
    secret: Option<&str>,
) -> jian_store::ConnectorAccount {
    seed_scoped_account(
        gateway,
        side,
        (plugin, kind, name),
        jian_store::ConnectorScope::Shared,
        config,
        secret,
    )
    .await
}

/// [`seed_account`], reached by the agents of `scope`.
pub async fn seed_scoped_account(
    gateway: &Gateway,
    side: &jian_testkit::Side,
    (plugin, kind, name): (&str, &str, &str),
    scope: jian_store::ConnectorScope,
    config: serde_json::Value,
    secret: Option<&str>,
) -> jian_store::ConnectorAccount {
    gateway
        .db
        .create_connector_account(
            &side.ctx,
            &jian_store::NewConnectorAccount {
                unique_name: false,
                plugin: plugin.to_owned(),
                kind: kind.to_owned(),
                name: name.to_owned(),
                scope,
                config,
            },
            secret.map(jian_store::secrets::Secret::new).as_ref(),
        )
        .await
        .unwrap()
}

/// A gateway that carries `registry`'s plugins, with two tenants seeded in its database.
pub async fn start_with_registry(
    settings: Settings,
    registry: jian_plugin_api::PluginRegistry,
) -> (Gateway, jian_testkit::TwoTenants) {
    let gateway = Gateway::start_with_plugins(settings, registry).await;
    let tenants = jian_testkit::TwoTenants::seed(&gateway.db).await;
    (gateway, tenants)
}

pub async fn stop(gateway: Gateway, runner: JobRunner) {
    runner
        .shutdown(Instant::now() + Duration::from_secs(5))
        .await;
    gateway.stop().await;
}
