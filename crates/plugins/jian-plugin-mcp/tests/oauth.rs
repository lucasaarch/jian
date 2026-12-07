//! Signing in to an MCP server with OAuth against a fake authorization server: discovery, dynamic
//! client registration, PKCE, the code exchange, tokens kept in the vault, and one refresh when
//! several calls find the token lapsed.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

mod support;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_util::future::BoxFuture;
use futures_util::future::join_all;
use jian_plugin_api::{
    AccountId, AccountRef, ConnectContext, ConnectFinish, ConnectHost, ConnectStart, HostError,
    HttpRequest, HttpResponse, NewAccount, PendingConnect, Plugin, PluginError, PluginHost, Secret,
};
use jian_plugin_mcp::McpPlugin;
use serde_json::{Value, json};
use support::authserver::{AuthServer, serve_auth};
use support::{Fake, TestHost, account, context, serve, tool};

const REDIRECT: &str = "http://localhost:3000/oauth/done";
const REF: &str = "ref-1";

/// What the gateway does for a plugin that connects: keeps one pending connect, makes accounts
/// (kept here, with their secrets), and sends real requests through the test host.
struct Gateway<'a> {
    host: &'a TestHost,
    pending: Mutex<HashMap<String, PendingConnect>>,
    created: Mutex<Vec<NewAccount>>,
    /// The accounts a person may sign in to again, and the secret each was given last.
    accounts: Mutex<HashMap<String, (AccountRef, Option<String>)>>,
}

impl<'a> Gateway<'a> {
    fn new(host: &'a TestHost) -> Self {
        Self {
            host,
            pending: Mutex::default(),
            created: Mutex::default(),
            accounts: Mutex::default(),
        }
    }

    fn knows(&self, account: &AccountRef) {
        self.accounts
            .lock()
            .unwrap()
            .insert(account.id.to_string(), (account.clone(), None));
    }

    fn context(&self) -> ConnectContext<'_> {
        ConnectContext::new(self, McpPlugin::default().permissions())
    }
}

impl ConnectHost for Gateway<'_> {
    fn create_account(&self, new: NewAccount) -> BoxFuture<'_, Result<AccountRef, HostError>> {
        Box::pin(async move {
            let made = AccountRef {
                id: AccountId::new("cna_new"),
                plugin: "mcp".to_owned(),
                kind: new.kind.clone(),
                name: new.name.clone(),
                config: new.config.clone(),
            };
            self.created.lock().unwrap().push(new);
            Ok(made)
        })
    }

    fn remember(&self, pending: PendingConnect) -> BoxFuture<'_, Result<(), HostError>> {
        Box::pin(async move {
            self.pending
                .lock()
                .unwrap()
                .insert(pending.account_ref.clone(), pending);
            Ok(())
        })
    }

    fn recall<'a>(
        &'a self,
        account_ref: &'a str,
    ) -> BoxFuture<'a, Result<Option<PendingConnect>, HostError>> {
        Box::pin(async move { Ok(self.pending.lock().unwrap().remove(account_ref)) })
    }

    fn http(&self, request: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, HostError>> {
        PluginHost::http(self.host, request)
    }

    fn account<'a>(
        &'a self,
        id: &'a AccountId,
    ) -> BoxFuture<'a, Result<Option<AccountRef>, HostError>> {
        Box::pin(async move {
            Ok(self
                .accounts
                .lock()
                .unwrap()
                .get(id.as_str())
                .map(|(account, _)| account.clone()))
        })
    }

    fn replace_secret<'a>(
        &'a self,
        id: &'a AccountId,
        secret: Secret,
    ) -> BoxFuture<'a, Result<(), HostError>> {
        Box::pin(async move {
            let mut accounts = self.accounts.lock().unwrap();
            let (_, kept) = accounts
                .get_mut(id.as_str())
                .ok_or_else(|| HostError::Refused("no such account".to_owned()))?;
            *kept = Some(secret.expose().to_owned());
            Ok(())
        })
    }
}

fn start_of(settings: Value) -> ConnectStart {
    ConnectStart {
        account_ref: REF.to_owned(),
        name: "wiki".to_owned(),
        return_to: REDIRECT.to_owned(),
        callback_url: REDIRECT.to_owned(),
        settings,
    }
}

fn finish_of(state: &str) -> ConnectFinish {
    ConnectFinish {
        account_ref: REF.to_owned(),
        handle: None,
        params: json!({ "code": "code-1", "state": state }),
    }
}

/// What a person gets back when they refuse to say why.
fn told(error: &PluginError) -> String {
    error.to_string()
}

struct World {
    fake: Arc<Fake>,
    auth: Arc<AuthServer>,
    host: TestHost,
    account: AccountRef,
    url: String,
}

async fn world(registers: bool, extra: Value) -> World {
    let (fake, url) = serve().await;
    let auth = serve_auth(registers).await;
    {
        let mut behaviour = fake.behaviour.lock().unwrap();
        behaviour.authorization_server = Some(auth.base.clone());
        behaviour.pages = vec![vec![tool("search", Some(true))]];
    }
    let mut config = json!({ "transport": "http", "url": url, "auth": "oauth" });
    for (key, value) in extra.as_object().into_iter().flatten() {
        config[key] = value.clone();
    }
    World {
        fake,
        auth,
        // What the account route stores for an account that has not signed in yet.
        host: TestHost::new(Some(r#"{"oauth":{}}"#)),
        account: account("cna_1", "wiki", config),
        url,
    }
}

/// What the person types: the server's address, and a client id when the authorization server
/// cannot register one.
fn settings(world: &World) -> Value {
    let mut settings = json!({ "url": world.url, "transport": "http" });
    if let Some(id) = world.account.config.get("oauthClientId") {
        settings["oauthClientId"] = id.clone();
    }
    settings
}

/// Starts a login and approves it (the fake needs only the challenge): the query of the address
/// the person is sent to.
async fn begin(world: &World, gateway: &Gateway<'_>) -> HashMap<String, String> {
    let started = McpPlugin::default()
        .connect_start(&gateway.context(), start_of(settings(world)))
        .await
        .unwrap();
    let query: HashMap<String, String> = url::Url::parse(&started.open_url)
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect();
    *world.auth.challenge.lock().unwrap() = Some(query["code_challenge"].clone());
    query
}

/// The whole login, after which the vault holds what the account was made with.
async fn sign_in(world: &World) -> HashMap<String, String> {
    let gateway = Gateway::new(&world.host);
    let query = begin(world, &gateway).await;
    McpPlugin::default()
        .connect_finish(&gateway.context(), finish_of(&query["state"]))
        .await
        .unwrap();
    let created = gateway.created.lock().unwrap();
    *world.host.secret.lock().unwrap() = created[0].secret.as_ref().map(|s| s.expose().to_owned());
    query
}

fn vault(host: &TestHost) -> String {
    host.secret.lock().unwrap().clone().unwrap()
}

fn expire(host: &TestHost) {
    let mut vault = host.secret.lock().unwrap();
    let mut doc: Value = serde_json::from_str(vault.as_deref().unwrap()).unwrap();
    doc["oauth"]["expires_at"] = json!(1);
    *vault = Some(doc.to_string());
}

#[tokio::test]
async fn a_login_registers_the_client_proves_pkce_and_keeps_the_tokens_in_the_vault() {
    let world = world(true, json!({})).await;
    let gateway = Gateway::new(&world.host);
    let plugin = McpPlugin::default();

    let started = plugin
        .connect_start(&gateway.context(), start_of(settings(&world)))
        .await
        .unwrap();
    let address = started.open_url;
    assert!(address.starts_with(&format!("{}/authorize?", world.auth.base)));
    let query: HashMap<String, String> = url::Url::parse(&address)
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect();
    assert_eq!(query["response_type"], "code");
    assert_eq!(query["client_id"], "client-1");
    assert_eq!(query["code_challenge_method"], "S256");
    assert_eq!(query["redirect_uri"], REDIRECT);
    assert_eq!(query["resource"], world.url);
    // The state is the reference the gateway minted, so the page the person lands on has it.
    assert_eq!(query["state"], REF);
    // Dynamic registration told the server where to send the person back.
    let registrations = world.auth.registrations.lock().unwrap().clone();
    assert_eq!(registrations.len(), 1);
    assert_eq!(registrations[0]["redirect_uris"][0], REDIRECT);
    *world.auth.challenge.lock().unwrap() = Some(query["code_challenge"].clone());
    // Nothing is made until the person is back.
    assert!(gateway.created.lock().unwrap().is_empty());

    // A callback that did not come from this login is refused and changes nothing.
    let error = plugin
        .connect_finish(&gateway.context(), finish_of("forged"))
        .await
        .unwrap_err();
    assert!(told(&error).contains("not started here"), "{error}");
    assert!(gateway.created.lock().unwrap().is_empty());

    // The gateway took the attempt with that call, so the person starts again.
    let again = begin(&world, &gateway).await;
    let made = plugin
        .connect_finish(&gateway.context(), finish_of(&again["state"]))
        .await
        .unwrap();
    assert_eq!(made.name, "wiki");
    let stored = {
        let created = gateway.created.lock().unwrap();
        assert_eq!(created.len(), 1);
        assert_eq!(created[0].kind, "server");
        assert_eq!(
            created[0].config,
            json!({ "transport": "http", "url": world.url, "auth": "oauth", "headers": [] })
        );
        created[0].secret.as_ref().unwrap().expose().to_owned()
    };
    assert!(
        stored.contains("at-1") && stored.contains("rt-1"),
        "{stored}"
    );
    // The verifier and state were for this login only.
    assert!(!stored.contains("verifier"), "{stored}");
    // A login finishes once.
    assert!(
        plugin
            .connect_finish(&gateway.context(), finish_of(&again["state"]))
            .await
            .is_err()
    );
    assert_eq!(gateway.created.lock().unwrap().len(), 1);

    // The token is what the server is asked with.
    *world.host.secret.lock().unwrap() = Some(stored);
    world.fake.behaviour.lock().unwrap().require = Some("Bearer at-1".to_owned());
    let ctx = context(&world.host, &world.account);
    plugin.prepare(&ctx).await.unwrap();
    assert_eq!(plugin.tools(&world.account).len(), 1);
}

#[tokio::test]
async fn signing_in_again_replaces_the_secret_of_the_account_and_makes_none() {
    let world = world(true, json!({})).await;
    let gateway = Gateway::new(&world.host);
    gateway.knows(&world.account);
    let plugin = McpPlugin::default();

    let mut asked = settings(&world);
    asked["accountId"] = json!("cna_1");
    let started = plugin
        .connect_start(&gateway.context(), start_of(asked))
        .await
        .unwrap();
    let query: HashMap<String, String> = url::Url::parse(&started.open_url)
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect();
    *world.auth.challenge.lock().unwrap() = Some(query["code_challenge"].clone());
    let made = plugin
        .connect_finish(&gateway.context(), finish_of(&query["state"]))
        .await
        .unwrap();

    assert_eq!(made.id.as_str(), "cna_1");
    assert!(gateway.created.lock().unwrap().is_empty());
    let accounts = gateway.accounts.lock().unwrap();
    let kept = accounts["cna_1"].1.as_deref().unwrap();
    assert!(kept.contains("at-1") && kept.contains("rt-1"), "{kept}");
}

#[tokio::test]
async fn signing_in_again_to_what_is_not_an_oauth_server_of_the_plugin_is_refused() {
    let (_, url) = serve().await;
    let host = TestHost::new(None);
    let gateway = Gateway::new(&host);
    let plain = account("cna_plain", "plain", support::http_config(&url));
    gateway.knows(&plain);
    let plugin = McpPlugin::default();
    for id in ["cna_plain", "cna_nobody"] {
        let error = plugin
            .connect_start(&gateway.context(), start_of(json!({ "accountId": id })))
            .await
            .unwrap_err();
        assert!(
            matches!(error, PluginError::Host(HostError::Refused(_))),
            "{error}"
        );
    }
}

#[tokio::test]
async fn calls_that_find_the_token_lapsed_share_one_refresh() {
    let world = world(true, json!({})).await;
    sign_in(&world).await;
    let ctx = context(&world.host, &world.account);
    world.fake.behaviour.lock().unwrap().require = Some("Bearer at-1".to_owned());
    let plugin = McpPlugin::default();
    plugin.prepare(&ctx).await.unwrap();

    expire(&world.host);
    world.fake.behaviour.lock().unwrap().require = Some("Bearer at-2".to_owned());
    let args = json!({});
    let calls = (0..5).map(|_| plugin.call(&ctx, "search", &args));
    for answer in join_all(calls).await {
        assert_eq!(answer.unwrap(), "search got {}");
    }
    // The refresh token rotates: a second refresh would have been refused as spent.
    assert_eq!(
        world
            .auth
            .refreshes
            .load(std::sync::atomic::Ordering::SeqCst),
        1
    );
    let stored = vault(&world.host);
    assert!(
        stored.contains("at-2") && stored.contains("rt-2"),
        "{stored}"
    );
}

#[tokio::test]
async fn a_revoked_login_says_to_sign_in_again_and_shows_no_token() {
    let world = world(true, json!({})).await;
    sign_in(&world).await;
    let ctx = context(&world.host, &world.account);
    expire(&world.host);
    *world.auth.revoked.lock().unwrap() = true;

    let plugin = McpPlugin::default();
    let error = plugin.prepare(&ctx).await.unwrap_err();
    assert!(error.contains("sign-in"), "{error}");
    for secret in ["at-1", "rt-1"] {
        assert!(!error.contains(secret), "{error}");
    }
    assert!(plugin.tools(&world.account).is_empty());
}

#[tokio::test]
async fn an_account_that_never_signed_in_has_no_tools_and_says_to_sign_in() {
    let world = world(true, json!({})).await;
    let ctx = context(&world.host, &world.account);
    let error = McpPlugin::default().prepare(&ctx).await.unwrap_err();
    assert!(error.contains("sign-in"), "{error}");
}

#[tokio::test]
async fn without_dynamic_registration_the_account_needs_a_client_id() {
    let without = world(false, json!({})).await;
    let gateway = Gateway::new(&without.host);
    let error = McpPlugin::default()
        .connect_start(&gateway.context(), start_of(settings(&without)))
        .await
        .unwrap_err();
    assert!(told(&error).contains("client id"), "{error}");

    let given = world(false, json!({ "oauthClientId": "registered-by-hand" })).await;
    let gateway = Gateway::new(&given.host);
    let started = McpPlugin::default()
        .connect_start(&gateway.context(), start_of(settings(&given)))
        .await
        .unwrap();
    assert!(
        started.open_url.contains("client_id=registered-by-hand"),
        "{}",
        started.open_url
    );
    assert!(given.auth.registrations.lock().unwrap().is_empty());
}

#[tokio::test]
async fn only_an_http_server_with_an_address_is_logged_in_to() {
    let host = TestHost::new(None);
    let gateway = Gateway::new(&host);
    let plugin = McpPlugin::default();
    for settings in [
        json!({ "transport": "stdio", "url": "http://x.example/mcp" }),
        json!({ "transport": "http" }),
        json!({ "transport": "http", "url": "ftp://x.example/mcp" }),
    ] {
        let error = plugin
            .connect_start(&gateway.context(), start_of(settings))
            .await
            .unwrap_err();
        assert!(
            matches!(error, PluginError::Host(HostError::Refused(_))),
            "{error}"
        );
    }
    assert!(gateway.pending.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_plugin_server_signs_in_and_refreshes_through_the_public_door_only() {
    // This host has no public door (the default refuses), so whatever goes out shows which door
    // it took: nothing may reach the authorization server through the open one.
    let world = world(true, json!({ "publicOnly": true })).await;
    let gateway = Gateway::new(&world.host);
    gateway.knows(&world.account);
    let started = McpPlugin::default()
        .connect_start(
            &gateway.context(),
            start_of(json!({ "accountId": "cna_1" })),
        )
        .await
        .unwrap_err();
    // Discovery found nothing, since every document it asked for was refused at the door; the
    // same start on a hand-added server finds them (the tests above).
    assert!(told(&started).contains("sign-in endpoints"), "{started}");
    assert!(world.auth.registrations.lock().unwrap().is_empty());

    // A login that is there already: its refresh takes the same door.
    sign_in(&world).await;
    expire(&world.host);
    let ctx = context(&world.host, &world.account);
    let error = McpPlugin::default().prepare(&ctx).await.unwrap_err();
    assert!(error.contains("public addresses only"), "{error}");
    let refreshes = world
        .auth
        .refreshes
        .load(std::sync::atomic::Ordering::SeqCst);
    assert_eq!(refreshes, 0);
}
