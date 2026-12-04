//! The gateway's lifecycle: its keys, its database, what it serves, and how it drains.

use std::future::Future;
use std::net::{SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Context as _;
use jian_channel_api::{Backoff, ChannelRegistry};
use jian_exec::Executor;
use jian_server::{
    AGENT_WAKE_KIND, AccountModels, AgentRunner, AgentWaker, AppState, ChannelHub, EventBus,
    JobOptions, JobRegistry, JobRequeue, JobRunner, LlmAccess, MemoryEventBus, ModelSource,
    RUN_KIND, RelayClient, RelayConfig, SCHEDULE_FIRE_KIND, SCHEDULE_RUN_KIND, ScheduleFirer,
    ScheduleRunner, Settings, THREAD_COMPACT_KIND, ThreadCompactor, run_link,
};
use jian_store::secrets::{LocalKeyring, MasterKeys as _};
use jian_store::{Database, SlotOptions, TenantCtx, TenantId, TenantStatus};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use jian_server::{CHANNEL_WEBHOOK_KIND, ChannelWebhookHandler};
use jian_server::{PLUGIN_WEBHOOK_KIND, PluginWebhookHandler};

/// How long requests and jobs may drain after the host asks the gateway to stop.
const DRAIN_DEADLINE: Duration = Duration::from_secs(8);

/// Bound blocking work because a password hash holds tens of MiB while it runs.
pub const MAX_BLOCKING_THREADS: usize = 32;

/// The file in the data directory that holds the master key when no variable gives one.
pub const MASTER_KEY_FILE: &str = "master.key";

/// Installs the filtered tracing and the redacted `WhatsApp` logging.
pub fn init_observability() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let format = tracing_subscriber::fmt().with_env_filter(filter);
    match crate::log::Log::behind(std::io::stdout()) {
        Ok(log) => format.with_writer(log).init(),
        Err(_) => format.init(),
    }
    if let Err(error) = jian_channel_whatsapp::install_log_redaction() {
        tracing::warn!(%error, "the WhatsApp log redaction was not installed");
    }
}

/// Resolves key material: `JIAN_MASTER_KEYS`, then `JIAN_MASTER_KEY`, then the key file.
pub fn master_keys(
    data_dir: &Path,
    master_keys: Option<&str>,
    active_key_id: Option<&str>,
    master_key: Option<&str>,
) -> anyhow::Result<LocalKeyring> {
    let master_keys = master_keys.filter(|text| !text.trim().is_empty());
    let master_key = master_key.filter(|text| !text.trim().is_empty());
    let (keyring, source) = if let Some(list) = master_keys {
        (
            LocalKeyring::from_json(list, active_key_id)
                .context("JIAN_MASTER_KEYS is not usable")?,
            "JIAN_MASTER_KEYS",
        )
    } else if let Some(key) = master_key {
        (
            LocalKeyring::from_single(key).context("JIAN_MASTER_KEY is not usable")?,
            "JIAN_MASTER_KEY",
        )
    } else {
        let path = data_dir.join(MASTER_KEY_FILE);
        let (keyring, created) = LocalKeyring::load_or_create(&path)
            .with_context(|| format!("cannot use the master key file {}", path.display()))?;
        if created {
            tracing::warn!(
                path = %path.display(),
                "generated a master key; back this file up, secrets cannot be read without it"
            );
        }
        (keyring, "the key file")
    };
    tracing::info!(
        source,
        active = keyring.active_key_id(),
        keys = ?keyring.key_ids(),
        "master keys loaded"
    );
    Ok(keyring)
}

/// The default per-user data directory.
pub fn default_data_dir() -> anyhow::Result<PathBuf> {
    let dirs = directories::ProjectDirs::from("", "", "jian")
        .context("no home directory to keep data in; set JIAN_DATA_DIR")?;
    Ok(dirs.data_dir().to_path_buf())
}

/// Brings the local tenant to the current schema and provisions its owner token.
pub async fn prepare(database: &Database, owner_token: &str) -> anyhow::Result<TenantCtx> {
    let report = database
        .migrate()
        .await
        .context("cannot migrate the database")?;
    tracing::info!(
        migrated = report.migrated.len(),
        failed = report.failed.len(),
        behind = report.behind().count(),
        ahead = report.ahead().count(),
        "tenant migrations finished"
    );
    for version in report.behind().chain(report.ahead()) {
        tracing::error!(
            tenant = %version.tenant,
            found = version.found,
            expected = version.expected,
            "tenant schema does not match this build; it will not be served"
        );
    }
    let tenant = TenantId::self_hosted();
    let status = database
        .create_tenant(&tenant)
        .await
        .context("cannot create the tenant")?;
    if status == TenantStatus::Created {
        tracing::info!(%tenant, "created the tenant of this install");
    }
    let ctx = database
        .tenant(tenant)
        .await
        .context("cannot open the tenant")?;
    database
        .set_owner_token(&ctx, owner_token)
        .await
        .context("cannot set the owner's token (JIAN_API_TOKEN needs at least 32 characters)")?;
    Ok(ctx)
}

/// Closes the database once every request, socket, and worker has released its handle.
pub async fn close(mut database: Arc<Database>) -> anyhow::Result<()> {
    for _ in 0..50 {
        match Arc::try_unwrap(database) {
            Ok(database) => {
                return database
                    .close()
                    .await
                    .context("cannot close the database cleanly");
            }
            Err(still_shared) => database = still_shared,
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    anyhow::bail!("connections still use the database after 5 s; it was not closed")
}

/// Every job kind served by this gateway runtime.
pub fn job_registry(
    models: &Arc<dyn ModelSource>,
    events: &Arc<dyn EventBus>,
    executor: &Arc<dyn Executor>,
    hub: &jian_server::MachineHub,
    pages: Option<Arc<jian_browser::Sessions>>,
    chat: Option<&ChannelHub>,
    plugins: jian_server::Plugins,
) -> JobRegistry {
    let registry = crate::debug_jobs::registry();
    let registry = if let Some(chat) = chat {
        registry.register(
            CHANNEL_WEBHOOK_KIND,
            Arc::new(ChannelWebhookHandler::new(chat.clone())),
        )
    } else {
        registry
    };
    // The same plugins the runs get, so a delivery is handled by what the runs would use.
    let registry = registry.register(
        PLUGIN_WEBHOOK_KIND,
        Arc::new(PluginWebhookHandler::new(plugins.clone())),
    );
    let mut runner = AgentRunner::new(models.clone(), executor.clone(), events.clone())
        .with_plugin_set(plugins)
        .with_time_zone(&zone());
    if let Some(chat) = chat {
        runner = runner.with_channels(chat.clone());
    }
    if let Some(pages) = pages {
        runner = runner.with_browser(pages);
    }
    {
        runner = runner
            .with_machine_screens(hub.clone())
            .with_machine_browsers(hub.clone());
    }
    registry
        .register(SCHEDULE_FIRE_KIND, Arc::new(ScheduleFirer))
        .register(
            SCHEDULE_RUN_KIND,
            Arc::new(ScheduleRunner::new(events.clone())),
        )
        .register(
            AGENT_WAKE_KIND,
            Arc::new(AgentWaker::new(models.clone(), events.clone())),
        )
        .register(
            THREAD_COMPACT_KIND,
            Arc::new(ThreadCompactor::new(models.clone(), events.clone())),
        )
        .register(RUN_KIND, Arc::new(runner))
}

/// The zone agents are told the time in: this machine's. A machine that does not say is on UTC.
fn zone() -> String {
    jiff::tz::TimeZone::system()
        .iana_name()
        .unwrap_or("UTC")
        .to_owned()
}

/// The address other replicas use for direct forwarding, independent of the public load balancer.
fn internal_address(listener: SocketAddr) -> anyhow::Result<String> {
    let configured = match std::env::var("JIAN_INSTANCE_URL") {
        Ok(address) => Some(address),
        Err(std::env::VarError::NotPresent) => None,
        Err(std::env::VarError::NotUnicode(_)) => {
            anyhow::bail!("JIAN_INSTANCE_URL must be valid UTF-8");
        }
    };
    internal_address_from(listener, configured.as_deref())
}

fn internal_address_from(listener: SocketAddr, configured: Option<&str>) -> anyhow::Result<String> {
    if let Some(address) = configured {
        let parsed = url::Url::parse(address).context("JIAN_INSTANCE_URL is not a URL")?;
        if parsed.scheme() != "http"
            || parsed.host().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.path() != "/"
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            anyhow::bail!("JIAN_INSTANCE_URL must be an http origin without credentials or a path");
        }
        return Ok(parsed.origin().ascii_serialization());
    }

    let discovered = listener.ip().is_unspecified();
    let ip = if discovered {
        let (bind, destination) = if listener.is_ipv4() {
            ("0.0.0.0:0", SocketAddr::from(([192, 0, 2, 1], 80)))
        } else {
            (
                "[::]:0",
                SocketAddr::from(([0x2001, 0x0db8, 0, 0, 0, 0, 0, 1], 80)),
            )
        };
        let socket = UdpSocket::bind(bind).context("cannot discover the gateway's internal IP")?;
        socket
            .connect(destination)
            .context("cannot discover the gateway's internal IP")?;
        socket.local_addr()?.ip()
    } else {
        listener.ip()
    };
    if ip.is_unspecified() || (discovered && ip.is_loopback()) {
        anyhow::bail!("cannot discover a routable gateway address; set JIAN_INSTANCE_URL");
    }
    Ok(format!("http://{}", SocketAddr::new(ip, listener.port())))
}

/// What the binary wires into the server: its knobs, and the channels it carries (the server
/// names none of them).
pub struct Wiring {
    /// The server's settings.
    pub settings: Settings,
    /// The chat channels of this build.
    pub channels: ChannelRegistry,
    /// The Jian relay to link to; `None` boots without one.
    pub relay: Option<RelayConfig>,
}

/// Serves until the supplied host signal resolves, then drains leases, channels, jobs, and sockets.
pub async fn serve<F>(
    addr: &str,
    database: &Arc<Database>,
    owner_source: &crate::owner_token::Source,
    wiring: Wiring,
    data_dir: &Path,
    browser: &crate::browser_flags::BrowserFlags,
    shutdown: F,
) -> anyhow::Result<()>
where
    F: Future<Output = ()> + Send,
{
    let Wiring {
        settings,
        channels,
        relay,
    } = wiring;
    let relay = relay.map(Arc::new);
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("cannot listen on {addr}"))?;
    let internal = internal_address(listener.local_addr()?)?;
    tracing::info!(address = %format!("http://{addr}"), instance_address = %internal, "jian is listening");
    match owner_source {
        crate::owner_token::Source::Variable => {
            tracing::info!(source = "JIAN_API_TOKEN", "owner token is available");
        }
        crate::owner_token::Source::NewFile(path) => {
            tracing::info!(source = "new file", path = %path.display(), "owner token was generated");
        }
        crate::owner_token::Source::File(path) => {
            tracing::info!(source = "file", path = %path.display(), "owner token was loaded");
        }
    }
    let mut keeper =
        jian_server::SlotKeeper::start(database.clone(), SlotOptions::default(), internal)
            .await
            .context("cannot take the slot leases")?;
    let slots = keeper.ownership();
    tracing::info!(
        instance = %keeper.instance(),
        slots = slots.count(),
        "this instance serves its slots"
    );
    let llm = LlmAccess::default();
    let events: Arc<dyn EventBus> = Arc::new(MemoryEventBus::new());
    let models: Arc<dyn ModelSource> = Arc::new(AccountModels::new(database.clone(), llm.clone()));
    let hub = jian_server::MachineHub::new();
    let executor: Arc<dyn Executor> = Arc::new(jian_server::AgentMachines::from_settings(
        database.clone(),
        hub.clone(),
        &settings,
        &data_dir.join("work"),
    ));
    // With no other machine there is one place to work: here, where the deploy allows it.
    let browsers = browser.find(
        &std::env::var_os("PATH").unwrap_or_default(),
        jian_server::browser_policy(),
    );
    if browsers.is_none() {
        tracing::info!("no browser found; agents have no browser and PDF/PNG are off");
    }
    let closing = CancellationToken::new();
    let chat = ChannelHub::new(
        database.clone(),
        slots.clone(),
        closing.clone(),
        Backoff::DEFAULT,
        channels,
    );
    if let Some(url) = &settings.public_url {
        chat.push_through(url.clone());
    }
    let ticking = CancellationToken::new();
    let registry = crate::plugins::builtin_plugins();
    for (plugin, why) in registry.rejected() {
        tracing::warn!(%plugin, %why, "a built-in plugin was rejected and is not available");
    }
    let mut plugins = jian_server::Plugins::new(registry).refreshing(database, ticking.clone());
    if let Some(config) = &relay {
        plugins = plugins.with_relay(RelayClient::new(config.clone()));
    }
    let runner = JobRunner::start(
        database.clone(),
        keeper.instance().clone(),
        slots.clone(),
        job_registry(
            &models,
            &events,
            &executor,
            &hub,
            browsers
                .as_ref()
                .map(crate::browser_flags::Browsers::sessions),
            Some(&chat),
            plugins.clone(),
        ),
        JobOptions::default(),
    )
    .await;
    let ticker = tokio::spawn(jian_server::run_ticker(database.clone(), ticking.clone()));
    let mut state = AppState::new(
        database.clone(),
        keeper.instance().clone(),
        slots,
        closing.clone(),
        settings,
        // The same ones the runs get, so an account that was just tried is ready for its first run.
        plugins,
    );
    state.channels = chat;
    let chat = state.channels.clone();
    let reconciling = tokio::spawn({
        let (channels, ticking) = (chat.clone(), ticking.clone());
        async move {
            loop {
                if let Err(error) = channels.reconcile().await {
                    tracing::warn!(%error, "starting the chat channels failed");
                }
                tokio::select! {
                    () = tokio::time::sleep(Duration::from_secs(10)) => {}
                    () = ticking.cancelled() => break,
                }
            }
        }
    });
    state.events = events;
    {
        state.hub = hub;
    }
    state.llm = llm;
    state.renderer = browsers
        .as_ref()
        .map(|b| Arc::new(jian_server::BrowserRenderer::new(Arc::clone(&b.browser))) as _);
    // Ends with the ticker, before the leases and the database go: an event it took is queued and
    // acked, or left for the relay to send again.
    let link = relay.map(|config| {
        tracing::info!(relay = config.url(), "linking to the relay");
        tokio::spawn(run_link(
            config,
            state.clone(),
            Backoff::DEFAULT,
            ticking.clone(),
        ))
    });
    let (stop, stopped) = oneshot::channel::<()>();
    let mut server = tokio::spawn(
        axum::serve(
            jian_server::prompt_listener(listener),
            jian_server::router(state).into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async {
            let _ = stopped.await;
        })
        .into_future(),
    );

    let mut jobs_until = Instant::now() + DRAIN_DEADLINE;
    let outcome = tokio::select! {
        () = shutdown => {
            tracing::info!("stop signal received; draining");
            jobs_until = Instant::now() + DRAIN_DEADLINE;
            keeper.begin_drain().await;
            tracing::info!("no longer serving tenants; open connections told to reconnect");
            let _ = stop.send(());
            if let Ok(joined) = tokio::time::timeout(DRAIN_DEADLINE, &mut server).await {
                tracing::info!("accepting stopped; connections closed");
                joined
                    .context("the server task failed")
                    .and_then(|ended| ended.context("the server stopped"))
            } else {
                tracing::warn!(?DRAIN_DEADLINE, "requests still running at the deadline; cutting them off");
                closing.cancel();
                server.abort();
                Ok(())
            }
        }
        joined = &mut server => {
            keeper.begin_drain().await;
            joined
                .context("the server task failed")
                .and_then(|ended| ended.context("the server stopped"))
        }
    };
    ticking.cancel();
    let _ = ticker.await;
    let _ = reconciling.await;
    if let Some(link) = link {
        let _ = link.await;
    }
    chat.shutdown().await;
    let stopped = runner.shutdown(jobs_until).await;
    if let Some(browsers) = &browsers {
        browsers.shutdown().await;
    }
    match keeper
        .finish_drain(&JobRequeue::new(database.clone()))
        .await
    {
        Ok(report) => tracing::info!(
            released = report.released,
            requeued = report.requeued,
            stopped,
            "slot leases released"
        ),
        Err(error) => {
            tracing::warn!(%error, "could not release the slot leases; they run out on their own");
        }
    }
    outcome
}

#[cfg(test)]
mod instance_address_tests {
    #![allow(clippy::expect_used, clippy::unwrap_used)]

    use super::internal_address_from;
    use std::net::SocketAddr;

    #[test]
    fn a_loopback_bind_keeps_its_local_address() {
        let listener: SocketAddr = "127.0.0.1:4410".parse().unwrap();
        assert_eq!(
            internal_address_from(listener, None).unwrap(),
            "http://127.0.0.1:4410"
        );
    }

    #[test]
    fn the_instance_address_override_is_an_origin() {
        let listener: SocketAddr = "0.0.0.0:4410".parse().unwrap();
        assert_eq!(
            internal_address_from(listener, Some("http://gateway.internal:4410/")).unwrap(),
            "http://gateway.internal:4410"
        );
    }

    #[test]
    fn the_instance_address_override_rejects_a_path() {
        let listener: SocketAddr = "0.0.0.0:4410".parse().unwrap();
        assert!(
            internal_address_from(listener, Some("http://gateway.internal:4410/path")).is_err()
        );
    }
}
