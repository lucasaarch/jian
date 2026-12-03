//! `jian-relay`: the Jian OAuth relay service. It reads its settings from the environment (see
//! `config`), migrates the `relay` schema, serves the relay's routes and `GET /health`, and drains
//! on SIGTERM.
//!
//! It serves plain HTTP: the platform in front of it ends the public TLS. The TLS that happens
//! here is outbound, to the providers (reqwest) and to Postgres (sqlx), and both use rustls with
//! ring, which `main` installs before any client exists.

mod config;
mod shutdown;

use std::time::Duration;

use anyhow::Context as _;
use axum::Json;
use axum::Router;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use jian_relay::{Clock, RelayState, RelayStore};
use serde_json::json;
use tokio::time::MissedTickBehavior;

use crate::shutdown::Shutdown;

/// How long requests get to finish after a stop signal, under the 10 s `docker stop` allows.
const DRAIN_DEADLINE: Duration = Duration::from_secs(8);

/// How often the binary sweeps the outbox. The link sweeps every few seconds once a gateway has
/// connected; this keeps the 24-hour retention going on a relay no gateway has reached yet.
const SWEEP_EVERY: Duration = Duration::from_secs(60);

/// How long `/health` waits for the database before saying it is down.
const HEALTH_DEADLINE: Duration = Duration::from_secs(2);

/// A provider call that hangs would hold a gateway's request; providers answer in seconds.
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(30);

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    init_logging();
    // reqwest and sqlx are built with rustls and no provider of their own: ring must be the
    // process's provider before either makes a TLS config, or the first connection panics. An
    // error means one is already installed, which is as good.
    drop(rustls::crypto::ring::default_provider().install_default());
    let settings = config::from_env(|name| std::env::var(name).ok())?;
    // Before the database: a signal during a slow start is kept, not fatal.
    let mut shutdown = Shutdown::install().context("cannot listen for stop signals")?;

    let store = RelayStore::connect(&settings.relay.database_url, settings.relay.max_connections)
        .await
        .context("cannot connect to the relay database (JIAN_RELAY_DATABASE_URL)")?;
    let served = serve(settings, store.clone(), &mut shutdown).await;
    store.close().await;
    served
}

async fn serve(
    settings: config::Settings,
    store: RelayStore,
    shutdown: &mut Shutdown,
) -> anyhow::Result<()> {
    store
        .migrate()
        .await
        .context("cannot migrate the relay schema")?;
    let http = reqwest::Client::builder()
        // A provider call carries the app's secrets in its body: a redirect is not followed, so
        // they never go to another host.
        .redirect(reqwest::redirect::Policy::none())
        .timeout(PROVIDER_TIMEOUT)
        .build()
        .context("cannot build the HTTP client")?;
    let relay = RelayState::new(settings.relay, store.clone(), http, Clock::system());
    let listener = tokio::net::TcpListener::bind(&settings.listen)
        .await
        .with_context(|| format!("cannot listen on {}", settings.listen))?;
    let addr = listener.local_addr().context("cannot read the address")?;
    tracing::info!(%addr, "relay listening");

    let sweeper = tokio::spawn(sweep_every(relay.clone()));
    let app = jian_relay::router(relay).merge(
        Router::new()
            .route("/health", get(health))
            .with_state(store),
    );
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let mut server = tokio::spawn(
        axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .into_future(),
    );
    let outcome = tokio::select! {
        () = shutdown.wait() => {
            tracing::info!("stop signal received; draining");
            let _ = stop.send(());
            if let Ok(joined) = tokio::time::timeout(DRAIN_DEADLINE, &mut server).await {
                joined
                    .context("the server task failed")
                    .and_then(|ended| ended.context("the server stopped"))
            } else {
                tracing::warn!(?DRAIN_DEADLINE, "requests still running at the deadline; cutting them off");
                server.abort();
                Ok(())
            }
        }
        joined = &mut server => joined
            .context("the server task failed")
            .and_then(|ended| ended.context("the server stopped")),
    };
    sweeper.abort();
    tracing::info!("relay stopped");
    outcome
}

/// `GET /health`: 200 while the database answers, 503 when it does not, as the gateway's does. The
/// relay does nothing useful without its database, so a platform should not route to it then.
async fn health(State(store): State<RelayStore>) -> (StatusCode, Json<serde_json::Value>) {
    let up = tokio::time::timeout(HEALTH_DEADLINE, store.is_up())
        .await
        .unwrap_or(false);
    if up {
        (
            StatusCode::OK,
            Json(json!({ "status": "ok", "database": "up" })),
        )
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "status": "unavailable", "database": "down" })),
        )
    }
}

/// Sweeps the outbox every [`SWEEP_EVERY`] until aborted.
async fn sweep_every(relay: RelayState) {
    let mut tick = tokio::time::interval(SWEEP_EVERY);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        if let Err(error) = relay.sweep().await {
            tracing::warn!(%error, "sweeping the outbox failed");
        }
    }
}

/// Logs to stdout, at `info` unless `RUST_LOG` says otherwise, with colours only on a terminal so
/// a container's log has none.
fn init_logging() {
    use std::io::IsTerminal as _;
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_ansi(std::io::stdout().is_terminal())
        .init();
}
