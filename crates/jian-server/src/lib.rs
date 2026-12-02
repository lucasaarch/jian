//! The HTTP and WebSocket server. The self-hosted build also serves the embedded web panel; the
//! local desktop build loads its panel in Tauri.
//!
//! It is the edge only: it authenticates a request, turns it into a call on `jian-runtime` or
//! `jian-store`, and writes the answer. It holds no domain rules and reads no environment; the
//! binary that embeds it passes its configuration in.
//!
//! # Who is calling
//!
//! In self-hosted and cloud builds, every API route but `/health` takes a bearer token, and
//! [`Principal`] is how a handler asks who holds it: `jo_` is the owner's, `jrm_` a machine's,
//! `jd_` a phone's. The local build serves only its loopback desktop and maps requests to its one
//! owner internally, so the webview sends no credential. The self-hosted panel's static assets
//! contain no tenant data and are public. Handlers never read a tenant from a path, header or
//! body; a bad bearer in authenticated builds is a 401 with no reason.
//!
//! # Homes, not people
//!
//! The gateway knows homes (tenants) and their tokens, not people. The owner token, a session
//! and a paired phone (`jd_`) all act as the home's owner: a self-hosted install is opened with
//! its owner token (`JIAN_API_TOKEN`), a Cloud home with a session (`js_`) that the control plane
//! asked the store for once the person signed in there. A machine's token does what it is for and
//! no more. Nobody signs in to the gateway itself: there is no password, no invitation and no
//! member.
//! `POST /v1/auth/logout` ends the session that calls it.
//!
//! # The two sockets
//!
//! - `/v1/machines/connect` is where Jian Remote's worker connects (`machines::worker_ws`): it
//!   says hello, is welcomed, and then takes tasks the `MachineHub` sends it. Its protocol is
//!   `jian_protocol::machine`.
//! - `/v1/ws` is the client's (`events::client_ws`): requests with ids, paged lists, and
//!   subscriptions to topics fed by the [`EventBus`]. Its protocol is `jian_protocol::client`.
//!
//! # Which instance serves a tenant
//!
//! Tenants are spread over 1024 slots, and each slot is leased to one gateway instance at a
//! time (`slots`). A socket whose tenant is not served by this instance is closed with
//! `CLOSE_RECONNECT`, and so is one whose slot is lost or whose instance drains. Routing the
//! client to the right replica is the edge's job (M6); this crate guarantees only that no two
//! instances serve a tenant at once.
//!
//! # Jobs
//!
//! Work that must survive a restart (runs, schedules, channel deliveries, webhooks) is a row in
//! `platform.jobs` and not a task in memory (`jobs`). Each instance runs the jobs of the slots it
//! owns, with the handlers the domains register by kind; the queue is at-least-once, with retry,
//! backoff and idempotency keys, and a drain hands back what it did not finish.
//!
//! # Where things are
//!
//! One folder per domain (`agents`, `artifacts`, `channels`, `connectors`, `events`, `http`, `llm`,
//! `machines`, `people`, `projects`, `runs`, `schedules`, `skills`, `threads`), each with the
//! routes it serves in its own `routes()`; `http::router` only merges them. [`ROUTES`] lists them
//! all by hand, so a route that is added without a line there fails a test.
//!
//! # What is behind a trait
//!
//! The [`EventBus`] and the [`RateLimiter`] keep their state in this process. Both are traits so a
//! gateway with several replicas can put a shared store behind them without touching a handler.

mod agents;
mod artifacts;
mod channels;
mod connectors;
mod events;
mod http;
mod jobs;
mod llm;
mod machines;
mod people;
mod projects;
mod runs;
mod schedules;
mod settings;
mod skills;
mod slots;
#[cfg(feature = "test-support")]
pub mod testing;
mod threads;

use std::sync::Arc;

use jian_store::Database;
use tokio_util::sync::CancellationToken;

pub use artifacts::export::{ArtifactRenderer, RenderFormat, Renderer};
pub use channels::hub::{ChannelHub, HubError, StrangerLimits};
pub use channels::intake::{
    CHANNEL_MESSAGE_EVENT, CHANNEL_UNKNOWN_SENDER_EVENT, Intake, ReplyError, receive, reply,
};
pub use channels::outbound;
#[cfg(feature = "channel-webhooks")]
pub use channels::webhook::{CHANNEL_WEBHOOK_KIND, ChannelWebhookHandler};
pub use connectors::plugin_host::ServerHost;
pub use connectors::plugin_tools::Plugins;
#[cfg(feature = "plugin-webhooks")]
pub use connectors::plugin_webhook::{
    DeliverError, Delivered, Delivery, MAX_DELIVERY_BODY, PLUGIN_WEBHOOK_KIND,
    PluginWebhookHandler, deliver,
};
pub use events::bus::{BUFFER_DELTAS, EventBus, MemoryEventBus, Subscription};
pub use http::auth::{AuthRejection, Principal};
pub use http::listener::prompt as prompt_listener;
pub use http::public_url::{InvalidPublicUrl, PublicUrl};
pub use http::rate::{
    Clock, Limit, ManualClock, MemoryRateLimiter, RateLimiter, SystemClock, Verdict,
};
pub use http::route_table::ROUTES;
pub use http::router::{router, router_with};
pub use jian_runtime::THREAD_COMPACT_KIND;
pub use jobs::{JobContext, JobError, JobHandler, JobOptions, JobRegistry, JobRequeue, JobRunner};
pub use llm::access::{LlmAccess, PendingLogins};
pub use llm::account_models::AccountModels;
pub use machines::browser_tools::{BrowserRenderer, browser_policy, browser_tools};
#[cfg(feature = "computer-use")]
pub use machines::computer_tools::{Computer, HelperCommand, Uses};
#[cfg(feature = "machines")]
pub use machines::exec::AgentMachines;
#[cfg(feature = "machines")]
pub use machines::hub::{DispatchError, HubCommand, MachineHub};
pub use people::tools::{TELL_CREATOR, people_tools, stranger_tools};
pub use runs::auto_continue::MAX_IDLE_CONTINUATIONS;
pub use runs::compact_job::{Model, ModelSource, ThreadCompactor};
pub use runs::run_job::{AgentRunner, RUN_KIND};
pub use runs::wake_job::{
    AGENT_WAKE_KIND, AgentWaker, NowMs, SETTLE_MS, round_tick, tick as wake_tick,
};
pub use runs::working::{Ended, EndedWatch, Left, Working, WorkingWatch};
pub use schedules::job::{SCHEDULE_FIRE_KIND, ScheduleFirer, run_ticker, tick};
pub use schedules::run_job::{SCHEDULE_RUN_KIND, ScheduleRunner, dispatch_tick};
#[cfg(feature = "local")]
pub use settings::LocalOwnerToken;
pub use settings::Settings;
pub use slots::{DrainReport, NoRunQueue, RunRequeue, SlotKeeper, SlotOwnership};

/// What every handler shares. Cloning is cheap: it is handles.
#[derive(Clone)]
pub struct AppState {
    /// The database. The binary keeps its own `Arc` to close it after the server stops.
    pub db: Arc<Database>,
    #[cfg(feature = "machines")]
    /// The machines connected here.
    pub hub: MachineHub,
    /// Where changes are published for clients.
    pub events: Arc<dyn EventBus>,
    /// Decides who must wait.
    pub limiter: Arc<dyn RateLimiter>,
    /// Which tenants this instance serves. The keeper that fills it in is the binary's.
    pub slots: SlotOwnership,
    /// Cancelled when the gateway stops: every open socket closes with "going away".
    pub shutdown: CancellationToken,
    /// The timings and limits.
    pub settings: Settings,
    /// How model providers are reached, and what their subscriptions last said of their usage.
    pub llm: LlmAccess,
    /// The built-in skills: the core's, and a plugin's once plugins can add some.
    pub catalog: Arc<jian_skills::Catalog>,
    /// What draws an artifact as PDF or PNG, which needs a browser. `None` where there is none:
    /// those two downloads answer 501.
    pub renderer: Option<Renderer>,
    /// The plugins this process carries, which a route uses to try an account before it keeps it.
    pub plugins: Plugins,
    /// The chat accounts this instance holds a connection for.
    pub channels: ChannelHub,
}

impl AppState {
    /// A state with this process's own hub, bus and limiter, serving the slots `slots` says, with
    /// the plugins the composition root built: the server knows no plugin of its own.
    #[must_use]
    pub fn new(
        db: Arc<Database>,
        slots: SlotOwnership,
        shutdown: CancellationToken,
        settings: Settings,
        plugins: Plugins,
    ) -> Self {
        Self {
            channels: ChannelHub::new(
                db.clone(),
                slots.clone(),
                shutdown.clone(),
                jian_channel_api::Backoff::DEFAULT,
                jian_channel_api::ChannelRegistry::new(),
            ),
            db,
            slots,
            #[cfg(feature = "machines")]
            hub: MachineHub::new(),
            events: Arc::new(MemoryEventBus::new()),
            limiter: Arc::new(MemoryRateLimiter::new(SystemClock::new())),
            shutdown,
            settings,
            llm: LlmAccess::default(),
            catalog: Arc::new(jian_skills::Catalog::core()),
            renderer: None,
            plugins,
        }
    }
}
