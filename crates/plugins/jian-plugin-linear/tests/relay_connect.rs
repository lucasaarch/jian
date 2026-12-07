//! Connecting Linear with Jian's own application, which the relay holds: the plugin's gateway
//! side against the whole relay (router, Postgres) and a fake Linear on a local port. The owner
//! gives no client id, the client secret never reaches the gateway, the browser comes back to the
//! gateway's page with the attempt's state, and the tokens are renewed through the relay.

#![cfg(feature = "relay")]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use jian_plugin_api::{
    ConnectFinish, ConnectStart, HostError, Plugin, PluginError, Secret as PluginSecret,
};
use jian_plugin_linear::LinearPlugin;
use jian_plugin_linear::config::{Config, Credentials, OAuthApp};
use jian_plugin_linear::oauth::bearer;
use jian_plugin_linear::relay::{CLIENT_ID, CLIENT_SECRET, LinearRelay, WEBHOOK_SECRET};
use jian_protocol::relay::ProviderId;
use jian_relay::{
    Clock, ProviderApp, Providers, RelayConfig, RelayState, RelayStore, Secret, router,
};
use jian_testkit::TestDb;
use serde_json::json;
use sqlx::{Connection as _, PgConnection};
use support::{Fake, Gateway, RelayLine, TestHost, account, context, serve};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
const HOME: &str = "https://home.example";
const CALLBACK: &str = "https://home.example/v1/public/plugin-callback";
const REF: &str = "AAAAAAAAAAAAAAAAAAAAAA.tenanta";
const APP_SECRET: &str = "synthetic-linear-app-secret";

/// The relay, with Linear's application pointed at the fake, and a key for `HOME`.
struct Relay {
    db: TestDb,
    base: String,
    key: String,
}

impl Relay {
    async fn start(linear: &str) -> Self {
        let db = TestDb::start(SCRATCH).await;
        let store = RelayStore::connect(&db.url, 4).await.unwrap();
        store.migrate().await.unwrap();
        let (_, key) = store.issue_key("home", HOME).await.unwrap();
        let mut config = json!({});
        config[CLIENT_ID] = json!("jian-linear-app");
        let app = ProviderApp {
            config,
            secrets: BTreeMap::from([
                (CLIENT_SECRET.to_owned(), Secret::new(APP_SECRET)),
                (
                    WEBHOOK_SECRET.to_owned(),
                    Secret::new("synthetic-webhook-secret"),
                ),
            ]),
        };
        let config = RelayConfig {
            database_url: db.url.clone(),
            max_connections: 4,
            public_origin: "https://relay.example".to_owned(),
            state_secret: Secret::new("synthetic-state-secret-of-enough-length"),
            providers: Providers::new().with(
                ProviderId::try_from("linear").unwrap(),
                Arc::new(LinearRelay::new().with_bases(linear, linear)),
                app,
            ),
        };
        let state = RelayState::new(config, store, reqwest::Client::new(), Clock::system());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router(state)).await });
        Self {
            db,
            base,
            key: key.expose().to_owned(),
        }
    }

    fn line(&self) -> RelayLine {
        RelayLine {
            base: self.base.clone(),
            key: self.key.clone(),
            tenant: "tenanta".to_owned(),
        }
    }

    async fn bindings(&self) -> Vec<(String, String)> {
        let mut conn = PgConnection::connect(self.db.url.expose()).await.unwrap();
        sqlx::query_as("SELECT tenant, external_id FROM relay.bindings")
            .fetch_all(&mut conn)
            .await
            .unwrap()
    }

    /// Linear's redirect to the relay, as the browser follows it: the relay's answer is where it
    /// sends the browser next.
    async fn linear_redirects(&self, query: &str) -> (u16, Option<String>) {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let response = client
            .get(format!("{}/v1/callback/linear?{query}", self.base))
            .send()
            .await
            .unwrap();
        let location = response
            .headers()
            .get("location")
            .map(|value| value.to_str().unwrap().to_owned());
        (response.status().as_u16(), location)
    }
}

fn query_of(address: &str) -> HashMap<String, String> {
    url::Url::parse(address)
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect()
}

async fn setup() -> (Arc<Fake>, String, Relay, Gateway) {
    drop(rustls::crypto::ring::default_provider().install_default());
    let (fake, base) = serve().await;
    let relay = Relay::start(&base).await;
    let mut gateway = Gateway::new();
    gateway.host.relay = Some(relay.line());
    (fake, base, relay, gateway)
}

fn start(base: &str) -> ConnectStart {
    ConnectStart {
        account_ref: REF.to_owned(),
        name: "acme".to_owned(),
        return_to: CALLBACK.to_owned(),
        callback_url: CALLBACK.to_owned(),
        // No client id: Jian's application. The bases are where the account's calls go.
        settings: json!({ "apiBase": base, "authBase": base }),
    }
}

#[tokio::test]
async fn linear_connects_through_the_relay_without_an_app_of_the_owners() {
    let (fake, base, relay, gateway) = setup().await;
    let ctx = gateway.context();

    let started = LinearPlugin
        .connect_start(&ctx, start(&base))
        .await
        .unwrap();
    assert!(
        started
            .open_url
            .starts_with(&format!("{base}/oauth/authorize?")),
        "{}",
        started.open_url
    );
    let authorize = query_of(&started.open_url);
    assert_eq!(authorize["client_id"], "jian-linear-app");
    assert_eq!(
        authorize["redirect_uri"],
        "https://relay.example/v1/callback/linear"
    );
    assert!(!started.open_url.contains(APP_SECRET));
    *fake.challenge.lock().unwrap() = Some(authorize["code_challenge"].clone());

    // Linear sends the person to the relay, which sends them on to the gateway's page with the
    // attempt's state and a one-time handle.
    let state = &authorize["state"];
    let (status, location) = relay
        .linear_redirects(&format!("code=good-code&state={state}"))
        .await;
    assert_eq!(status, 303);
    let location = location.unwrap();
    assert!(location.starts_with(&format!("{CALLBACK}?")), "{location}");
    let back = query_of(&location);
    assert_eq!(back["state"], REF);

    let made = LinearPlugin
        .connect_finish(
            &ctx,
            ConnectFinish {
                account_ref: REF.to_owned(),
                handle: Some(back["handle"].clone()),
                params: json!(back),
            },
        )
        .await
        .unwrap();
    assert_eq!(made.name, "acme");
    let (config, vault) = {
        let created = gateway.created.lock().unwrap();
        let new = &created[0];
        (
            new.config.clone(),
            new.secret.as_ref().unwrap().expose().to_owned(),
        )
    };
    assert_eq!(config["externalId"], "org1");
    let credentials = Credentials::read(&PluginSecret::new(vault.clone())).unwrap();
    assert_eq!(credentials.app, OAuthApp::Relay);
    assert_eq!(credentials.access_token.as_deref(), Some("lin_at_first"));
    assert_eq!(credentials.refresh_token.as_deref(), Some("lin_rt_first"));
    assert!(
        !vault.contains(APP_SECRET),
        "the app's secret stays at the relay"
    );
    // The workspace is bound to this tenant, so its webhooks reach it.
    assert_eq!(
        relay.bindings().await,
        [("tenanta".to_owned(), "org1".to_owned())]
    );

    // The handle and the attempt are spent.
    let again = LinearPlugin
        .connect_finish(
            &ctx,
            ConnectFinish {
                account_ref: REF.to_owned(),
                handle: Some(back["handle"].clone()),
                params: json!(back),
            },
        )
        .await;
    assert!(again.is_err());
    assert_eq!(gateway.created.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_handle_from_another_attempt_or_a_wrong_state_makes_nothing() {
    let (fake, base, relay, gateway) = setup().await;
    let ctx = gateway.context();
    let started = LinearPlugin
        .connect_start(&ctx, start(&base))
        .await
        .unwrap();
    let authorize = query_of(&started.open_url);
    *fake.challenge.lock().unwrap() = Some(authorize["code_challenge"].clone());
    let (_, location) = relay
        .linear_redirects(&format!("code=good-code&state={}", authorize["state"]))
        .await;
    let back = query_of(&location.unwrap());

    let forged = LinearPlugin
        .connect_finish(
            &ctx,
            ConnectFinish {
                account_ref: REF.to_owned(),
                handle: Some(back["handle"].clone()),
                params: json!({ "state": "AAAAAAAAAAAAAAAAAAAAAB.tenanta" }),
            },
        )
        .await;
    assert!(forged.is_err());
    // A state the relay did not sign is refused there and goes nowhere.
    let (status, location) = relay
        .linear_redirects("code=good-code&state=forged.state")
        .await;
    assert_eq!((status, location), (400, None));
    assert!(gateway.created.lock().unwrap().is_empty());
    assert_eq!(relay.bindings().await, Vec::<(String, String)>::new());
}

#[tokio::test]
async fn the_tokens_are_renewed_through_the_relay_and_a_spent_one_asks_for_a_sign_in() {
    let (fake, base, relay, _) = setup().await;
    let mut host = TestHost::with(&json!({
        "app": "relay", "accessToken": "lin_at_old", "refreshToken": "lin_rt_old", "expiresAt": 1
    }));
    host.relay = Some(relay.line());
    let linear = account("acme", &base, false);
    let ctx = context(&host, &linear);
    let config = Config::parse(&linear.config).unwrap();

    let token = bearer(&ctx, &config, None).await.unwrap();
    assert_eq!(token.expose(), "lin_at_refreshed_1");
    let kept = Credentials::read(&PluginSecret::new(host.vault())).unwrap();
    assert_eq!(kept.refresh_token.as_deref(), Some("lin_rt_refreshed_1"));
    assert_eq!(kept.app, OAuthApp::Relay);
    assert_eq!(fake.refreshes.load(std::sync::atomic::Ordering::SeqCst), 1);

    // Linear refuses the refresh token: the account must be signed in to again, and the stored
    // pair is left as it was.
    *fake.refresh_fails.lock().unwrap() = true;
    let lapsed = json!({
        "app": "relay", "accessToken": "lin_at_old", "refreshToken": "lin_rt_spent", "expiresAt": 1
    });
    *host.secret.lock().unwrap() = Some(lapsed.to_string());
    let refused = bearer(&ctx, &config, None).await;
    assert!(
        matches!(
            refused,
            Err(jian_plugin_linear::error::LinearError::NeedsLogin)
        ),
        "{refused:?}"
    );
    assert_eq!(host.vault(), lapsed.to_string());
}

#[tokio::test]
async fn without_a_relay_the_plugin_says_so() {
    let (_, base) = serve().await;
    let gateway = Gateway::new();
    let started = LinearPlugin
        .connect_start(&gateway.context(), start(&base))
        .await;
    assert!(matches!(
        started,
        Err(PluginError::Host(HostError::RelayNotConfigured))
    ));
}
