//! Connecting GitHub through Jian's App, held by a scripted relay: the start sends the PKCE
//! challenge and the gateway's callback, the finish proves the verifier and makes an installation
//! account the relay's deliveries find, with no key in the vault, and a connect works once.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better"
)]

mod support;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_plugin_api::{ConnectFinish, ConnectMode, ConnectStart, Plugin, WebhookRequest};
use jian_plugin_github::{GithubPlugin, KIND_INSTALLATION, KIND_LEGACY_TOKEN};
use ring::digest::{SHA256, digest};
use serde_json::{Value, json};
use support::connect::{AUTHORIZE_URL, ConnectFake};
use support::{EXCHANGE_PATH, INSTALLATION, START_PATH};

const CALLBACK: &str = "https://home.example/v1/public/connect/tenant-a/ref-1/callback";
const RETURN_TO: &str = "https://home.example/plugins";

fn start_request(account_ref: &str) -> ConnectStart {
    ConnectStart {
        account_ref: account_ref.to_owned(),
        name: String::new(),
        return_to: RETURN_TO.to_owned(),
        callback_url: CALLBACK.to_owned(),
        settings: json!({}),
    }
}

fn finish_request(account_ref: &str, handle: Option<&str>) -> ConnectFinish {
    ConnectFinish {
        account_ref: account_ref.to_owned(),
        handle: handle.map(str::to_owned),
        params: json!({}),
    }
}

fn relay_call(host: &ConnectFake, path: &str) -> Value {
    host.relay_calls
        .lock()
        .unwrap()
        .iter()
        .find(|(p, _)| p == path)
        .map(|(_, body)| body.clone())
        .unwrap()
}

#[test]
fn github_connects_in_the_browser_with_nothing_to_fill_in() {
    assert_eq!(GithubPlugin.connect_mode(), ConnectMode::Browser);
    assert!(GithubPlugin.connect_fields().is_empty());
    // The token kind is only for accounts older versions made: told to connect again.
    assert_eq!(GithubPlugin.kinds(), [KIND_INSTALLATION, KIND_LEGACY_TOKEN]);
}

#[tokio::test]
async fn the_start_sends_the_challenge_and_the_callback_and_opens_the_install_page() {
    let host = ConnectFake::new();
    let ctx = host.ctx();
    let started = GithubPlugin
        .connect_start(&ctx, start_request("ref-1"))
        .await
        .unwrap();
    assert_eq!(started.open_url, AUTHORIZE_URL);

    let sent = relay_call(&host, START_PATH);
    assert_eq!(sent["accountRef"], "ref-1");
    // The relay sends the browser back to the gateway, which finishes by itself.
    assert_eq!(sent["returnTo"], CALLBACK);
    // The challenge is the S256 of the verifier kept for the finish, which never left.
    let pending = host.pending.lock().unwrap();
    let kept = pending["ref-1"]
        .verifier
        .as_ref()
        .unwrap()
        .expose()
        .to_owned();
    assert!((43..=128).contains(&kept.len()), "{}", kept.len());
    assert_eq!(
        sent["codeChallenge"],
        URL_SAFE_NO_PAD.encode(digest(&SHA256, kept.as_bytes()))
    );
    assert!(!sent.to_string().contains(&kept));
    assert_eq!(pending["ref-1"].return_to, RETURN_TO);
}

#[tokio::test]
async fn two_starts_make_two_verifiers() {
    let host = ConnectFake::new();
    let ctx = host.ctx();
    for account_ref in ["ref-1", "ref-2"] {
        GithubPlugin
            .connect_start(&ctx, start_request(account_ref))
            .await
            .unwrap();
    }
    let pending = host.pending.lock().unwrap();
    assert_ne!(
        pending["ref-1"].verifier.as_ref().unwrap().expose(),
        pending["ref-2"].verifier.as_ref().unwrap().expose()
    );
}

#[tokio::test]
async fn the_finish_makes_an_installation_account_with_no_key() {
    let host = ConnectFake::new();
    let ctx = host.ctx();
    GithubPlugin
        .connect_start(&ctx, start_request("ref-1"))
        .await
        .unwrap();
    let made = GithubPlugin
        .connect_finish(&ctx, finish_request("ref-1", Some("hnd_acme")))
        .await
        .unwrap();

    assert_eq!(made.name, "acme");
    assert_eq!(made.kind, KIND_INSTALLATION);
    assert_eq!(
        made.config,
        json!({
            "externalId": INSTALLATION.to_string(),
            "installationId": INSTALLATION,
            "login": "acme",
            "accountType": "Organization",
            "apiBase": "https://api.github.com",
        })
    );
    // The exchange carried the verifier the start kept.
    let exchanged = relay_call(&host, EXCHANGE_PATH);
    assert_eq!(exchanged["handle"], "hnd_acme");
    assert!(exchanged["codeVerifier"].as_str().is_some());

    // The vault holds an empty document: no key, no token yet.
    let accounts = host.accounts.lock().unwrap();
    let secret: Value = serde_json::from_str(accounts[0].1.as_deref().unwrap()).unwrap();
    assert_eq!(secret, json!({}));
    assert!(secret.get("privateKey").is_none());
}

#[tokio::test]
async fn a_delivery_for_the_installation_names_the_account_the_finish_made() {
    let host = ConnectFake::new();
    let ctx = host.ctx();
    GithubPlugin
        .connect_start(&ctx, start_request("ref-1"))
        .await
        .unwrap();
    let made = GithubPlugin
        .connect_finish(&ctx, finish_request("ref-1", Some("hnd_acme")))
        .await
        .unwrap();
    let delivery = WebhookRequest {
        headers: vec![("x-github-event".to_owned(), "ping".to_owned())],
        body: json!({ "installation": { "id": INSTALLATION } })
            .to_string()
            .into_bytes(),
        path: "/webhook".to_owned(),
    };
    // The gateway matches `config.externalId` against this.
    assert_eq!(
        GithubPlugin.external_id(&delivery).as_deref(),
        made.config["externalId"].as_str()
    );
}

#[tokio::test]
async fn a_connect_finishes_once_and_only_after_a_start() {
    let host = ConnectFake::new();
    let ctx = host.ctx();
    let never = GithubPlugin
        .connect_finish(&ctx, finish_request("ref-9", Some("hnd_acme")))
        .await
        .unwrap_err();
    assert!(never.to_string().contains("not started here"), "{never}");

    GithubPlugin
        .connect_start(&ctx, start_request("ref-1"))
        .await
        .unwrap();
    GithubPlugin
        .connect_finish(&ctx, finish_request("ref-1", Some("hnd_acme")))
        .await
        .unwrap();
    let again = GithubPlugin
        .connect_finish(&ctx, finish_request("ref-1", Some("hnd_acme")))
        .await
        .unwrap_err();
    assert!(again.to_string().contains("already used"), "{again}");
    assert_eq!(host.accounts.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_finish_without_a_handle_or_with_a_used_one_makes_nothing() {
    let host = ConnectFake::new();
    let ctx = host.ctx();
    GithubPlugin
        .connect_start(&ctx, start_request("ref-1"))
        .await
        .unwrap();
    let bare = GithubPlugin
        .connect_finish(&ctx, finish_request("ref-1", None))
        .await
        .unwrap_err();
    assert!(bare.to_string().contains("connect GitHub again"), "{bare}");

    GithubPlugin
        .connect_start(&ctx, start_request("ref-2"))
        .await
        .unwrap();
    let unknown = GithubPlugin
        .connect_finish(&ctx, finish_request("ref-2", Some("hnd_stale")))
        .await
        .unwrap_err();
    assert!(
        unknown.to_string().contains("connect GitHub again"),
        "{unknown}"
    );
    assert!(host.accounts.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_second_connect_of_the_same_login_is_refused() {
    let host = ConnectFake::new();
    let ctx = host.ctx();
    GithubPlugin
        .connect_start(&ctx, start_request("ref-1"))
        .await
        .unwrap();
    GithubPlugin
        .connect_finish(&ctx, finish_request("ref-1", Some("hnd_acme")))
        .await
        .unwrap();
    // GitHub installs an App once per user or organization, so the same login again is the same
    // installation: the account is named after it, and the host's unique names refuse the twin.
    let again = host.handles.lock().unwrap().insert(
        "hnd_twice".to_owned(),
        json!({ "external": { "id": INSTALLATION.to_string(), "label": "acme", "data": {} } }),
    );
    assert!(again.is_none());
    GithubPlugin
        .connect_start(&ctx, start_request("ref-2"))
        .await
        .unwrap();
    let twin = GithubPlugin
        .connect_finish(&ctx, finish_request("ref-2", Some("hnd_twice")))
        .await
        .unwrap_err();
    assert_eq!(
        twin.to_string(),
        "a GitHub account named acme is already connected; disconnect it first to connect it again"
    );
    assert_eq!(host.accounts.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_gateway_without_a_relay_says_so_and_keeps_nothing() {
    let host = ConnectFake::new();
    *host.no_relay.lock().unwrap() = true;
    let ctx = host.ctx();
    let why = GithubPlugin
        .connect_start(&ctx, start_request("ref-1"))
        .await
        .unwrap_err();
    assert!(why.to_string().contains("Jian relay"), "{why}");
    assert!(host.pending.lock().unwrap().is_empty());
}
