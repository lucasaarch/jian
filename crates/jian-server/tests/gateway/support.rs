//! A real gateway in this process (embedded Postgres, the real router on loopback) and the
//! clients that talk to it: raw sockets for both protocols, and the real worker.

// Helpers here are not `#[test]` functions, so clippy's tests-may-unwrap does not reach them.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(dead_code)]

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use jian_protocol::client::{
    ApiError, CLIENT_PATH, CLIENT_PROTOCOL_VERSION, ClientHello, ClientMessage, ClientRequest,
    ClientResponse, Delta, RequestId, ServerMessage,
};
use jian_protocol::machine::{
    CONNECT_PATH, GatewayMessage, Hello, PROTOCOL_VERSION, UiState, WorkerMessage,
};
use jian_remote::files::FilesConfig;
use jian_remote::log::Logger;
use jian_remote::state::StateFile;
use jian_remote::transport::WsTransport;
use jian_remote::worker::{Exit, Timings, Worker, WorkerConfig};
use jian_server::{
    AppState, JobRunner, ManualClock, MemoryEventBus, MemoryRateLimiter, NoRunQueue, Settings,
    SlotKeeper,
};
use jian_store::{Database, DatabaseSource, DatabaseUrl, SlotOptions, TenantCtx, TenantId};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};
use tokio_util::sync::CancellationToken;

/// Long enough for a loaded CI machine, short enough that a hang fails fast.
pub const WAIT: Duration = Duration::from_secs(15);

/// The plugins a gateway of these tests has unless a test brings its own.
pub fn real_plugins() -> jian_plugin_api::PluginRegistry {
    jian_plugin_api::PluginRegistry::new()
}

fn builtin_plugins() -> jian_server::Plugins {
    jian_server::Plugins::new(real_plugins())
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

impl Gateway {
    /// A gateway on a database of its own (a copy in the run's shared server), with the default lease timing: the one instance, with
    /// every slot.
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
        llm: jian_server::LlmAccess,
    ) -> Self {
        let home = jian_testkit::TestDatabase::create(env!("CARGO_TARGET_TMPDIR")).await;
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
        let mut gateway = Self::serve(
            Arc::new(db),
            url,
            settings,
            slots,
            Some(home),
            llm,
            builtin_plugins(),
        )
        .await;
        gateway.blobs = blobs;
        gateway
    }

    /// As `start`, with these plugins in place of the built-in ones.
    pub async fn start_with_plugins(
        settings: Settings,
        registry: jian_plugin_api::PluginRegistry,
    ) -> Self {
        let home = jian_testkit::TestDatabase::create(env!("CARGO_TARGET_TMPDIR")).await;
        let url = home.url.clone();
        let blobs = home.dir.path().join("blobs");
        let db = Database::open(DatabaseSource::External(url.clone()))
            .await
            .unwrap()
            .with_master_keys(jian_testkit::master_keys())
            .with_artifact_links(true)
            .with_blobs(Arc::new(jian_store::DiskBlobs::new(blobs.clone())));
        db.migrate().await.unwrap();
        let mut gateway = Self::serve(
            Arc::new(db),
            url,
            settings,
            SlotOptions::default(),
            Some(home),
            no_network(),
            jian_server::Plugins::new(registry),
        )
        .await;
        gateway.blobs = blobs;
        gateway
    }

    #[cfg(feature = "local")]
    pub async fn start_with_local_owner(token: &str) -> Self {
        let home = jian_testkit::TestDatabase::create(env!("CARGO_TARGET_TMPDIR")).await;
        let url = home.url.clone();
        let blobs = home.dir.path().join("blobs");
        let database = Database::open(DatabaseSource::External(url.clone()))
            .await
            .unwrap()
            .with_master_keys(jian_testkit::master_keys())
            .with_artifact_links(true)
            .with_blobs(Arc::new(jian_store::DiskBlobs::new(blobs.clone())));
        database.migrate().await.unwrap();
        let tenant = TenantId::self_hosted();
        database.create_tenant(&tenant).await.unwrap();
        let ctx = database.tenant(tenant).await.unwrap();
        database.set_owner_token(&ctx, token).await.unwrap();
        let settings = Settings {
            local_owner_token: Some(jian_server::LocalOwnerToken::new(token.to_owned())),
            ..Settings::default()
        };
        let mut gateway = Self::serve(
            Arc::new(database),
            url,
            settings,
            SlotOptions::default(),
            Some(home),
            no_network(),
            builtin_plugins(),
        )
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
        let mut gateway = Self::serve(
            Arc::new(db),
            self.url.clone(),
            settings,
            slots,
            None,
            no_network(),
            builtin_plugins(),
        )
        .await;
        gateway.blobs.clone_from(&self.blobs);
        gateway
    }

    async fn serve(
        db: Arc<Database>,
        url: DatabaseUrl,
        settings: Settings,
        slots: SlotOptions,
        home: Option<jian_testkit::TestDatabase>,
        llm: jian_server::LlmAccess,
        plugins: jian_server::Plugins,
    ) -> Self {
        let keeper = SlotKeeper::start(db.clone(), slots).await.unwrap();

        let clock = Arc::new(ManualClock::default());
        let stop = CancellationToken::new();
        let state = AppState {
            db: db.clone(),
            #[cfg(feature = "machines")]
            hub: jian_server::MachineHub::new(),
            events: Arc::new(MemoryEventBus::new()),
            limiter: Arc::new(MemoryRateLimiter::new(clock.clone())),
            slots: keeper.ownership(),
            shutdown: stop.clone(),
            settings,
            llm,
            catalog: Arc::new(jian_skills::Catalog::core()),
            renderer: None,
            plugins,
            channels: jian_server::ChannelHub::new(
                db.clone(),
                keeper.ownership(),
                stop.clone(),
                jian_channel_api::Backoff::DEFAULT,
                jian_channel_api::ChannelRegistry::new(),
            ),
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app =
            jian_server::router(state.clone()).into_make_service_with_connect_info::<SocketAddr>();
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
    pub async fn run_jobs(&self, registry: jian_server::JobRegistry) -> jian_server::JobRunner {
        let options = jian_server::JobOptions {
            poll_every: Duration::from_millis(40),
            retry: jian_store::RetryPolicy {
                base: Duration::from_millis(30),
                cap: Duration::from_millis(30),
            },
            ..jian_server::JobOptions::default()
        };
        jian_server::JobRunner::start(
            self.db.clone(),
            self.keeper.as_ref().unwrap().instance().clone(),
            self.state.slots.clone(),
            registry,
            options,
        )
        .await
    }

    /// What this gateway serves.
    pub fn slots(&self) -> jian_server::SlotOwnership {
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
    pub async fn finish_drain(&mut self) -> jian_server::DrainReport {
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

/// Opens a WebSocket at `path`, with the token as a bearer when there is one. A refusal before
/// the upgrade comes back as the HTTP status.
pub async fn dial(addr: SocketAddr, path: &str, token: Option<&str>) -> Result<Socket, u16> {
    let mut request = format!("ws://{addr}{path}").into_client_request().unwrap();
    if let Some(token) = token {
        request
            .headers_mut()
            .insert("authorization", format!("Bearer {token}").parse().unwrap());
    }
    match connect_async(request).await {
        Ok((socket, _)) => Ok(socket),
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
            Err(response.status().as_u16())
        }
        Err(other) => panic!("not an HTTP refusal: {other}"),
    }
}

/// Reads until the socket closes and says with which code; `None` for no close frame.
pub async fn closed_with(socket: &mut Socket) -> Option<u16> {
    let wait = async {
        loop {
            match socket.next().await {
                Some(Ok(Message::Close(frame))) => return frame.map(|frame| u16::from(frame.code)),
                Some(Ok(_)) => {}
                Some(Err(_)) | None => return None,
            }
        }
    };
    tokio::time::timeout(WAIT, wait)
        .await
        .expect("the socket closes")
}

/// A GET over plain HTTP: the status and the body.
pub async fn http_get(addr: SocketAddr, path: &str, token: Option<&str>) -> (u16, String) {
    http_request(addr, "GET", path, token, None).await
}

/// A POST with a JSON body over plain HTTP: the status and the body.
pub async fn http_post(
    addr: SocketAddr,
    path: &str,
    token: Option<&str>,
    json: &serde_json::Value,
) -> (u16, String) {
    http_request(addr, "POST", path, token, Some(&json.to_string())).await
}

pub async fn http_request(
    addr: SocketAddr,
    method: &str,
    path: &str,
    token: Option<&str>,
    json: Option<&str>,
) -> (u16, String) {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let auth = token.map_or_else(String::new, |token| {
        format!("Authorization: Bearer {token}\r\n")
    });
    let body = json.map_or_else(String::new, |json| {
        format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{json}",
            json.len()
        )
    });
    let end = if json.is_some() { "" } else { "\r\n" };
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\n{auth}Connection: close\r\n{body}{end}"
    );
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.unwrap();
    let status = answer.split(' ').nth(1).unwrap().parse().unwrap();
    let body = answer.split("\r\n\r\n").nth(1).unwrap_or_default();
    (status, body.to_owned())
}

/// A client of `/v1/ws`, after its hello and the welcome.
pub struct Client {
    pub socket: Socket,
    inbox: VecDeque<ServerMessage>,
    next_id: u32,
}

impl Client {
    pub async fn open(addr: SocketAddr, token: &str) -> Self {
        let mut socket = dial(addr, CLIENT_PATH, Some(token)).await.unwrap();
        let hello = ClientMessage::Hello(ClientHello {
            protocol_version: CLIENT_PROTOCOL_VERSION,
        });
        socket
            .send(Message::text(serde_json::to_string(&hello).unwrap()))
            .await
            .unwrap();
        let mut client = Self {
            socket,
            inbox: VecDeque::new(),
            next_id: 0,
        };
        assert!(matches!(
            client.read().await,
            ServerMessage::Welcome(welcome) if welcome.protocol_version == CLIENT_PROTOCOL_VERSION
        ));
        client
    }

    async fn read(&mut self) -> ServerMessage {
        loop {
            let frame = tokio::time::timeout(WAIT, self.socket.next())
                .await
                .expect("the gateway says something")
                .expect("the socket is open")
                .expect("a readable frame");
            if let Message::Text(text) = frame {
                return serde_json::from_str(text.as_str()).unwrap();
            }
        }
    }

    pub async fn send_raw(&mut self, text: &str) {
        self.socket.send(Message::text(text)).await.unwrap();
    }

    /// Sends a request and waits for its answer; deltas that arrive first are kept for
    /// [`Client::delta`].
    pub async fn call(&mut self, request: ClientRequest) -> Result<ClientResponse, ApiError> {
        self.next_id += 1;
        let id = RequestId::from(format!("r{}", self.next_id));
        let message = ClientMessage::Request {
            id: id.clone(),
            request,
        };
        self.send_raw(&serde_json::to_string(&message).unwrap())
            .await;
        loop {
            match self.read().await {
                ServerMessage::Reply { id: got, response } if got == id => return Ok(response),
                ServerMessage::Error {
                    id: Some(got),
                    error,
                } if got == id => return Err(error),
                other => self.inbox.push_back(other),
            }
        }
    }

    /// The next message that is not an answer.
    pub async fn next(&mut self) -> ServerMessage {
        match self.inbox.pop_front() {
            Some(message) => message,
            None => self.read().await,
        }
    }

    pub async fn delta(&mut self) -> Delta {
        match self.next().await {
            ServerMessage::Delta(delta) => delta,
            other => panic!("expected a delta, got {other:?}"),
        }
    }

    /// Whether nothing arrives for a while.
    pub async fn quiet(&mut self, wait: Duration) -> bool {
        if !self.inbox.is_empty() {
            return false;
        }
        tokio::time::timeout(wait, self.read()).await.is_err()
    }
}

/// A worker that is only a socket: says hello with the capabilities it is given.
pub struct RawWorker {
    pub socket: Socket,
}

impl RawWorker {
    pub async fn connect(addr: SocketAddr, token: &str) -> Result<Self, u16> {
        Ok(Self {
            socket: dial(addr, CONNECT_PATH, Some(token)).await?,
        })
    }

    pub async fn say_hello(&mut self, version: u32, capabilities: &[&str]) {
        let hello = WorkerMessage::Hello(Hello {
            protocol_version: version,
            worker_version: "0.0.0-test".into(),
            os: "linux".into(),
            arch: "x86_64".into(),
            hostname: "raw".into(),
            system: "Test OS".into(),
            capabilities: capabilities.iter().map(|cap| (*cap).to_owned()).collect(),
            ui_state: UiState::Unknown,
        });
        self.socket
            .send(Message::text(serde_json::to_string(&hello).unwrap()))
            .await
            .unwrap();
    }

    /// Connects, says hello and returns once welcomed.
    pub async fn welcomed(addr: SocketAddr, token: &str, capabilities: &[&str]) -> Self {
        let mut worker = Self::connect(addr, token).await.unwrap();
        worker.say_hello(PROTOCOL_VERSION, capabilities).await;
        match worker.next().await {
            GatewayMessage::Welcome(welcome) => {
                assert_eq!(welcome.protocol_version, PROTOCOL_VERSION);
                assert!(welcome.machine_id.is_some());
            }
            other => panic!("expected a welcome, got {other:?}"),
        }
        worker
    }

    pub async fn next(&mut self) -> GatewayMessage {
        loop {
            let frame = tokio::time::timeout(WAIT, self.socket.next())
                .await
                .expect("the gateway says something")
                .expect("the socket is open")
                .expect("a readable frame");
            if let Message::Text(text) = frame {
                return serde_json::from_str(text.as_str()).unwrap();
            }
        }
    }
}

/// The real worker of `jian-remote`, connected to `url` with `token`.
pub struct RealWorker {
    stop: CancellationToken,
    handle: JoinHandle<Exit>,
}

impl RealWorker {
    pub fn start(url: &str, token: &str) -> Self {
        let worker = Worker::new(
            Box::new(WsTransport::new(url, token).unwrap()),
            WorkerConfig {
                version: "0.0.0-test".into(),
                files: FilesConfig::default(),
                helper: None,
                update: None,
                state: StateFile::new(None, "0.0.0-test"),
                log: Arc::new(Logger::silent()),
                timings: Timings {
                    ping: Duration::from_millis(500),
                    silence: Duration::from_secs(30),
                    welcome: Duration::from_secs(5),
                    backoff_base: Duration::from_millis(50),
                    backoff_max: Duration::from_millis(300),
                    update_grace: Duration::from_millis(100),
                    ui_state: Duration::from_secs(60),
                    computer_tick: Duration::from_secs(60),
                },
            },
        );
        let stop = CancellationToken::new();
        let handle = tokio::spawn(worker.run(stop.clone()));
        Self { stop, handle }
    }

    pub async fn stop(self) -> Exit {
        self.stop.cancel();
        tokio::time::timeout(WAIT, self.handle)
            .await
            .expect("the worker stops")
            .unwrap()
    }
}

/// A gateway that cannot reach any provider or models.dev: a closed port answers at once, with no
/// retry, so a test of the route's errors is quick and never leaves the machine.
pub fn no_network() -> jian_server::LlmAccess {
    let http = jian_llm::HttpConfig {
        max_retries: 0,
        ..jian_llm::HttpConfig::default()
    };
    jian_server::LlmAccess {
        catalog: jian_llm::ModelCatalog::new("http://127.0.0.1:9/models.json", http.clone()),
        http,
        ..jian_server::LlmAccess::default()
    }
}

/// A request with a body of raw bytes and the answer as bytes: the status, the head and the body.
pub async fn http_bytes(
    addr: SocketAddr,
    method: &str,
    path: &str,
    token: &str,
    body: Option<&[u8]>,
) -> (u16, String, Vec<u8>) {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let length = body.map_or_else(String::new, |b| format!("Content-Length: {}\r\n", b.len()));
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer {token}\r\n\
         Content-Type: application/octet-stream\r\n{length}Connection: close\r\n\r\n"
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    if let Some(body) = body {
        stream.write_all(body).await.unwrap();
    }
    let mut answer = Vec::new();
    stream.read_to_end(&mut answer).await.unwrap();
    let split = answer
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .expect("a head");
    let head = String::from_utf8_lossy(&answer[..split]).into_owned();
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    (status, head, answer[split + 4..].to_vec())
}

/// The name the tests give a channel that needs nothing: no credential, one account per agent.
pub const FAKE_KIND: &str = "fakechat";

/// A channel's declarations, for a test's fake.
pub fn fake_spec(kind: &str) -> jian_channel_api::ChannelSpec {
    jian_channel_api::ChannelSpec::new(jian_channel_api::ChannelKind::new(kind))
}

/// A channel of `kind` whose every account is `fake`, declaring `spec`.
pub fn fake_provider(
    spec: jian_channel_api::ChannelSpec,
    fake: &jian_channel_api::fake::FakeChannel,
) -> Arc<dyn jian_channel_api::ChannelProvider> {
    Arc::new(jian_channel_api::fake::FakeProvider::sharing(
        spec,
        fake.clone(),
    ))
}

/// A channel that is registered but cannot open here.
pub fn unavailable_provider(
    spec: jian_channel_api::ChannelSpec,
) -> Arc<dyn jian_channel_api::ChannelProvider> {
    Arc::new(jian_channel_api::fake::FakeProvider::unavailable(spec))
}
