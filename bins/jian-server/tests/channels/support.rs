//! A gateway on loopback with the channels `bins/jian-server` builds: embedded Postgres, the real router
//! and the real hub, with the registry the binary would inject.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use jian_channel_api::{Backoff, ChannelRegistry};
use jian_server::{AppState, ChannelHub, Settings, SlotKeeper};
use jian_store::{Database, DatabaseSource, SlotOptions};
use jian_testkit::{TestDatabase, TwoTenants};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

pub struct Gateway {
    pub addr: SocketAddr,
    pub db: Arc<Database>,
    pub state: AppState,
    pub tenants: TwoTenants,
    keeper: SlotKeeper,
    stop: CancellationToken,
    server: tokio::task::JoinHandle<()>,
    home: TestDatabase,
}

impl Gateway {
    pub async fn start(registry: ChannelRegistry, settings: Settings) -> Self {
        let home = TestDatabase::create(env!("CARGO_TARGET_TMPDIR")).await;
        let db = Database::open(DatabaseSource::External(home.url.clone()))
            .await
            .unwrap()
            .with_master_keys(jian_testkit::master_keys());
        db.migrate().await.unwrap();
        let db = Arc::new(db);
        let tenants = TwoTenants::seed(&db).await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let keeper =
            SlotKeeper::start(db.clone(), SlotOptions::default(), format!("http://{addr}"))
                .await
                .unwrap();
        let stop = CancellationToken::new();
        let public_url = settings.public_url.clone();
        let mut state = AppState::new(
            db.clone(),
            keeper.instance().clone(),
            keeper.ownership(),
            stop.clone(),
            settings,
            jian_server::Plugins::new(jian_server_bin::plugins::builtin_plugins()),
        );
        state.channels = ChannelHub::new(
            db.clone(),
            keeper.ownership(),
            stop.clone(),
            Backoff::DEFAULT,
            registry,
        );
        if let Some(url) = public_url {
            state.channels.push_through(url);
        }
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
            tenants,
            keeper,
            stop,
            server,
            home,
        }
    }

    pub fn url(&self, path: &str) -> String {
        format!("http://{}{path}", self.addr)
    }

    /// One request as `token`: the status and the JSON body (null when it has none).
    pub async fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        token: &str,
        body: Option<Value>,
    ) -> (u16, Value) {
        let mut request = reqwest::Client::new()
            .request(method, self.url(path))
            .bearer_auth(token);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    /// A new agent of the tenant `token` belongs to.
    pub async fn agent(&self, token: &str, name: &str) -> String {
        let (status, made) = self
            .call(
                reqwest::Method::POST,
                "/v1/agents",
                token,
                Some(serde_json::json!({ "name": name })),
            )
            .await;
        assert!(matches!(status, 200 | 201), "{made}");
        made["id"].as_str().unwrap().to_owned()
    }

    /// A new account of `provider` on a new agent, as its id and the response status.
    pub async fn account(&self, token: &str, agent: &str, body: Value) -> (u16, Value) {
        self.call(
            reqwest::Method::POST,
            &format!("/v1/agents/{agent}/channels"),
            token,
            Some(body),
        )
        .await
    }

    /// The jobs of `kind` queued for the instance's slots, claimed.
    pub async fn claim(&self, kind: &str) -> Vec<jian_store::Job> {
        self.db
            .claim_jobs(
                self.keeper.instance(),
                &self.state.slots.held(),
                &[kind.to_owned()],
                10,
                Duration::from_secs(30),
            )
            .await
            .unwrap()
    }

    pub async fn stop(mut self) {
        self.state.channels.shutdown().await;
        self.keeper.begin_drain().await;
        self.keeper
            .finish_drain(&jian_server::NoRunQueue)
            .await
            .unwrap();
        self.stop.cancel();
        let _ = tokio::time::timeout(Duration::from_secs(15), self.server).await;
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
        self.home.remove().await;
    }
}
