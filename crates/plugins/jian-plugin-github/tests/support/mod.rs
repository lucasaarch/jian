//! A fake GitHub over HTTP, a host that sends real requests to it, and a scripted Jian relay that
//! mints installation tokens and runs the App's install. Never the real network.

#![allow(dead_code, clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountId, AccountRef, AgentEvent, HostError, HttpRequest, HttpResponse,
    Permission, PluginHost, RelayCall, Secret, SecretChange,
};
use ring::signature::{RSA_PKCS1_2048_8192_SHA256, UnparsedPublicKey};
use serde_json::{Value, json};

pub const KEY_PKCS1: &str = include_str!("../fixtures/app-key-pkcs1.pem");
pub const KEY_PKCS8: &str = include_str!("../fixtures/app-key-pkcs8.pem");
const PUBLIC_KEY: &str = include_str!("../fixtures/app-key-public.b64");

pub mod connect;

pub const PERMISSIONS: &[Permission] = &[
    Permission::Secret,
    Permission::SecretWrite,
    Permission::Http,
    Permission::Events,
    Permission::Claims,
    Permission::Relay,
];

/// Where the relay's calls for GitHub go, as `jian_protocol::relay` builds them.
pub const ACCESS_PATH: &str = "/v1/token/github/access";
pub const START_PATH: &str = "/v1/connect/github/start";
pub const EXCHANGE_PATH: &str = "/v1/connect/github/exchange";
/// The installation the scripted relay binds and mints for.
pub const INSTALLATION: u64 = 678;

/// What the fake saw of one request.
#[derive(Clone, Debug)]
pub struct Seen {
    pub method: String,
    pub path: String,
    pub query: String,
    pub authorization: Option<String>,
    pub body: Value,
}

/// The fake's behaviour, changed by a test while it runs.
pub struct Behaviour {
    /// Canned answers by `METHOD /path`; anything else is a 404.
    pub routes: HashMap<String, (u16, Value)>,
    /// Tokens the API no longer accepts (revoked).
    pub revoked: Vec<String>,
}

pub struct Fake {
    pub behaviour: Mutex<Behaviour>,
    pub seen: Mutex<Vec<Seen>>,
}

impl Fake {
    pub fn route(&self, key: &str, status: u16, body: Value) {
        self.behaviour
            .lock()
            .unwrap()
            .routes
            .insert(key.to_owned(), (status, body));
    }

    pub fn requests(&self, method: &str, path: &str) -> Vec<Seen> {
        self.seen
            .lock()
            .unwrap()
            .iter()
            .filter(|s| s.method == method && s.path == path)
            .cloned()
            .collect()
    }
}

/// Whether `jwt` is an App JWT signed with the fixture key, naming `app_id`, that lives at most
/// ten minutes: what GitHub checks.
pub fn valid_jwt(jwt: &str, app_id: &str) -> bool {
    let parts: Vec<&str> = jwt.split('.').collect();
    let [header, claims, signature] = parts[..] else {
        return false;
    };
    let Ok(public) = STANDARD.decode(PUBLIC_KEY.trim()) else {
        return false;
    };
    let Ok(signature) = URL_SAFE_NO_PAD.decode(signature) else {
        return false;
    };
    let signed = format!("{header}.{claims}");
    if UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA256, public)
        .verify(signed.as_bytes(), &signature)
        .is_err()
    {
        return false;
    }
    let Ok(claims) = URL_SAFE_NO_PAD.decode(claims) else {
        return false;
    };
    let claims: Value = serde_json::from_slice(&claims).unwrap_or(Value::Null);
    let (iat, exp) = (
        claims["iat"].as_i64().unwrap_or(0),
        claims["exp"].as_i64().unwrap_or(0),
    );
    claims["iss"] == app_id && exp > iat && exp - iat <= 600
}

async fn handle(
    State(fake): State<Arc<Fake>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let authorization = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    fake.seen.lock().unwrap().push(Seen {
        method: method.to_string(),
        path: uri.path().to_owned(),
        query: uri.query().unwrap_or_default().to_owned(),
        authorization: authorization.clone(),
        body: serde_json::from_slice(&body).unwrap_or(Value::Null),
    });
    let bearer = authorization
        .as_deref()
        .and_then(|a| a.strip_prefix("Bearer "))
        .unwrap_or_default();
    let behaviour = fake.behaviour.lock().unwrap();
    if !bearer.starts_with("ghs_") || behaviour.revoked.iter().any(|t| t == bearer) {
        return (
            StatusCode::UNAUTHORIZED,
            json!({ "message": format!("Bad credentials for {bearer}") }).to_string(),
        )
            .into_response();
    }
    match behaviour.routes.get(&format!("{method} {}", uri.path())) {
        Some((status, answer)) => {
            (StatusCode::from_u16(*status).unwrap(), answer.to_string()).into_response()
        }
        None => (
            StatusCode::NOT_FOUND,
            json!({ "message": "Not Found" }).to_string(),
        )
            .into_response(),
    }
}

/// Starts the fake; the address is its API base.
pub async fn serve() -> (Arc<Fake>, String) {
    let fake = Arc::new(Fake {
        behaviour: Mutex::new(Behaviour {
            routes: HashMap::new(),
            revoked: Vec::new(),
        }),
        seen: Mutex::default(),
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(handle).with_state(fake.clone());
    tokio::spawn(async move { axum::serve(listener, app).await });
    (fake, base)
}

/// The scripted relay's minting, changed by a test while it runs.
pub struct Minting {
    /// Seconds a minted token lives.
    pub ttl: i64,
    /// Time a mint takes, so concurrent callers overlap.
    pub delay: Duration,
    /// The refusal (`code`, `message`) the relay answers instead of a token.
    pub refusal: Option<(String, String)>,
    /// The gateway has no relay.
    pub no_relay: bool,
}

pub struct TestHost {
    pub secret: Mutex<Option<String>>,
    pub client: reqwest::Client,
    /// Held while a secret is being changed, as the vault holds its row.
    pub lock: tokio::sync::Mutex<()>,
    pub events: Mutex<Vec<AgentEvent>>,
    /// The claims held, as `account/key`.
    pub claims: Mutex<std::collections::HashSet<String>>,
    /// Events of this kind cannot be written.
    pub failing_kind: Mutex<Option<String>>,
    pub minting: Mutex<Minting>,
    /// Every relay call, as (path, body) after the host filled in the tenant.
    pub relay_calls: Mutex<Vec<(String, Value)>>,
    /// Tokens the relay minted.
    pub mints: AtomicUsize,
}

impl TestHost {
    /// A host whose vault holds what a connect leaves: an empty document, no token yet.
    pub fn new() -> Self {
        Self::with_secret(&json!({}).to_string())
    }

    /// A host whose vault holds `secret`.
    pub fn with_secret(secret: &str) -> Self {
        drop(rustls::crypto::ring::default_provider().install_default());
        Self {
            secret: Mutex::new(Some(secret.to_owned())),
            client: reqwest::Client::new(),
            lock: tokio::sync::Mutex::new(()),
            events: Mutex::default(),
            claims: Mutex::default(),
            failing_kind: Mutex::default(),
            minting: Mutex::new(Minting {
                ttl: 3600,
                delay: Duration::ZERO,
                refusal: None,
                no_relay: false,
            }),
            relay_calls: Mutex::default(),
            mints: AtomicUsize::new(0),
        }
    }

    pub fn vault(&self) -> String {
        self.secret.lock().unwrap().clone().unwrap_or_default()
    }

    pub fn mints(&self) -> usize {
        self.mints.load(Ordering::SeqCst)
    }
}

/// The relay's answer to a refused call, as the gateway's relay client hands it to a plugin.
pub(crate) fn refusal(code: &str, message: &str) -> HostError {
    HostError::RelayRefused {
        code: code.to_owned(),
        message: message.to_owned(),
    }
}

impl PluginHost for TestHost {
    fn secret<'a>(
        &'a self,
        _account: &'a AccountId,
    ) -> BoxFuture<'a, Result<Option<Secret>, HostError>> {
        Box::pin(async move { Ok(self.secret.lock().unwrap().as_deref().map(Secret::new)) })
    }

    fn update_secret<'a>(
        &'a self,
        _account: &'a AccountId,
        change: SecretChange<'a>,
    ) -> BoxFuture<'a, Result<bool, HostError>> {
        Box::pin(async move {
            let _held = self.lock.lock().await;
            let current = self.secret.lock().unwrap().clone();
            let Some(current) = current else {
                return Ok(false);
            };
            let next = change(Secret::new(current))
                .await
                .map_err(HostError::Failed)?;
            *self.secret.lock().unwrap() = Some(next.expose().to_owned());
            Ok(true)
        })
    }

    fn http(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>> {
        Box::pin(async move {
            let method = reqwest::Method::from_bytes(request.method.as_bytes()).unwrap();
            let mut builder = self.client.request(method, &request.url);
            for (name, value) in &request.headers {
                builder = builder.header(name, value);
            }
            if let Some(body) = request.body {
                builder = builder.body(body);
            }
            let response = builder
                .send()
                .await
                .map_err(|error| HostError::Failed(error.without_url().to_string()))?;
            let status = response.status().as_u16();
            let body = response.bytes().await.unwrap().to_vec();
            Ok(HttpResponse {
                status,
                headers: Vec::new(),
                body,
            })
        })
    }

    fn emit<'a>(
        &'a self,
        _account: &'a AccountId,
        event: AgentEvent,
    ) -> BoxFuture<'a, Result<(), HostError>> {
        Box::pin(async move {
            if self.failing_kind.lock().unwrap().as_deref() == Some(event.kind.as_str()) {
                return Err(HostError::Failed("the inbox is not writable".to_owned()));
            }
            let mut events = self.events.lock().unwrap();
            // As the store does: an event with a key already there counts once.
            if event.key.is_none() || !events.iter().any(|e| e.key == event.key) {
                events.push(event);
            }
            Ok(())
        })
    }

    fn claim_once<'a>(
        &'a self,
        account: &'a AccountId,
        key: &'a str,
    ) -> BoxFuture<'a, Result<bool, HostError>> {
        Box::pin(async move {
            Ok(self
                .claims
                .lock()
                .unwrap()
                .insert(format!("{account}/{key}")))
        })
    }

    fn release_claim<'a>(&'a self, account: &'a AccountId, key: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            self.claims
                .lock()
                .unwrap()
                .remove(&format!("{account}/{key}"));
        })
    }

    /// The relay's token door: a token for [`INSTALLATION`] bound to this tenant, or the refusal
    /// a test set.
    fn relay(&self, call: RelayCall) -> BoxFuture<'_, Result<Value, HostError>> {
        Box::pin(async move {
            let mut body = call.body;
            // As the gateway does: the tenant is the host's, whatever the plugin wrote.
            body["tenant"] = json!("tenant-a");
            self.relay_calls
                .lock()
                .unwrap()
                .push((call.path.clone(), body.clone()));
            let (ttl, delay, refused, no_relay) = {
                let m = self.minting.lock().unwrap();
                (m.ttl, m.delay, m.refusal.clone(), m.no_relay)
            };
            if no_relay {
                return Err(HostError::RelayNotConfigured);
            }
            if call.path != ACCESS_PATH {
                return Err(HostError::Refused("not a relay call of github".to_owned()));
            }
            if let Some((code, message)) = refused {
                return Err(refusal(&code, &message));
            }
            if body["externalId"].as_str() != Some(INSTALLATION.to_string().as_str()) {
                return Err(refusal("not_bound", "that installation is not bound here"));
            }
            tokio::time::sleep(delay).await;
            let n = self.mints.fetch_add(1, Ordering::SeqCst) + 1;
            Ok(json!({
                "token": format!("ghs_synthetic{n}"),
                "expiresAt": jiff::Timestamp::now().as_second() + ttl,
            }))
        })
    }
}

/// An installation that hands pull requests to `agent` for review.
pub fn reviewing_account(name: &str, login: &str, base: &str, agent: &str) -> AccountRef {
    let mut account = account(name, login, base);
    account.config["reviewAgent"] = json!(agent);
    account
}

pub fn account(name: &str, login: &str, base: &str) -> AccountRef {
    AccountRef {
        id: AccountId::new(format!("cna_{name}")),
        plugin: "github".to_owned(),
        kind: "installation".to_owned(),
        name: name.to_owned(),
        config: json!({
            "externalId": INSTALLATION.to_string(), "installationId": INSTALLATION,
            "login": login, "apiBase": base,
        }),
    }
}

pub fn context<'a>(host: &'a TestHost, account: &'a AccountRef) -> AccountContext<'a> {
    AccountContext::new(host, account, PERMISSIONS)
}
