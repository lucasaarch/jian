//! Connecting a Linear workspace through the generic flow, against a fake Linear: the sign-in with
//! PKCE, the state the gateway minted, the workspace the account learns, and nothing secret in
//! what is kept or shown.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use std::collections::HashMap;

use jian_plugin_api::{AccountId, AccountRef, ConnectFinish, ConnectStart, Plugin, Secret};
use jian_plugin_linear::LinearPlugin;
use jian_plugin_linear::config::Credentials;
use serde_json::{Value, json};
use support::{Gateway, serve};

const REF: &str = "ref-1";
const REDIRECT: &str = "http://127.0.0.1:9/callback";
const CLIENT_SECRET: &str = "client-secret-synthetic";

fn start(base: &str, settings: Value) -> ConnectStart {
    let mut settings = settings;
    settings["apiBase"] = json!(base);
    settings["authBase"] = json!(base);
    ConnectStart {
        account_ref: REF.to_owned(),
        name: "acme".to_owned(),
        return_to: REDIRECT.to_owned(),
        callback_url: REDIRECT.to_owned(),
        settings,
    }
}

fn app(extra: &Value) -> Value {
    let mut settings = json!({ "clientId": "client-synthetic", "clientSecret": CLIENT_SECRET });
    settings
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    settings
}

fn back(code: &str, state: &str) -> ConnectFinish {
    ConnectFinish {
        account_ref: REF.to_owned(),
        handle: None,
        params: json!({ "code": code, "state": state }),
    }
}

fn query_of(address: &str) -> HashMap<String, String> {
    url::Url::parse(address)
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect()
}

#[tokio::test]
async fn the_sign_in_proves_pkce_and_the_tokens_stay_in_the_vault() {
    let (fake, base) = serve().await;
    let gateway = Gateway::new();
    let ctx = gateway.context();
    let started = LinearPlugin
        .connect_start(&ctx, start(&base, app(&json!({ "actorApp": true }))))
        .await
        .unwrap();
    let query = query_of(&started.open_url);
    assert_eq!(query["code_challenge_method"], "S256");
    assert_eq!(query["actor"], "app");
    assert_eq!(query["state"], REF);
    assert!(
        query["scope"].contains("app:assignable"),
        "{}",
        started.open_url
    );
    assert!(!started.open_url.contains(CLIENT_SECRET));
    *fake.challenge.lock().unwrap() = Some(query["code_challenge"].clone());

    // A callback that is not the one this sign-in made, and a wrong code, make no account. The
    // pending connect is the gateway's one-time: each failure spends it.
    LinearPlugin
        .connect_finish(&ctx, back("good-code", "forged-state"))
        .await
        .unwrap_err();
    assert!(gateway.created.lock().unwrap().is_empty());
    for code in ["wrong-code", "good-code"] {
        let again = LinearPlugin
            .connect_start(&ctx, start(&base, app(&json!({}))))
            .await
            .unwrap();
        let challenge = query_of(&again.open_url)["code_challenge"].clone();
        *fake.challenge.lock().unwrap() = Some(challenge);
        let done = LinearPlugin.connect_finish(&ctx, back(code, REF)).await;
        assert_eq!(done.is_ok(), code == "good-code", "{code}");
        assert_eq!(
            gateway.created.lock().unwrap().len(),
            usize::from(code == "good-code")
        );
    }

    // The account knows which workspace it is, has no secret in its settings, and the vault
    // holds the tokens and the client secret.
    let (made_kind, made_name, made_config, made_secret) = {
        let created = gateway.created.lock().unwrap();
        let made = &created[0];
        (
            made.kind.clone(),
            made.name.clone(),
            made.config.clone(),
            made.secret.as_ref().map(|s| s.expose().to_owned()),
        )
    };
    assert_eq!(
        (made_kind.as_str(), made_name.as_str()),
        ("workspace", "acme")
    );
    assert_eq!(made_config["externalId"], "org1");
    assert_eq!(made_config["apiBase"], base.as_str());
    assert!(!made_config.to_string().contains(CLIENT_SECRET));
    let kept = Credentials::read(&Secret::new(made_secret.unwrap())).unwrap();
    assert_eq!(kept.access_token.as_deref(), Some("lin_at_first"));
    assert_eq!(kept.client_secret.as_deref(), Some(CLIENT_SECRET));
    assert_eq!(kept.client_id, "client-synthetic");
    let debug = format!("{kept:?}");
    assert!(
        !debug.contains("lin_at_first") && !debug.contains("lin_rt_first"),
        "{debug}"
    );
    // The token was used to ask which workspace it is.
    assert_eq!(
        fake.graphql.lock().unwrap()[0].authorization,
        "Bearer lin_at_first"
    );

    // Used once: the same callback cannot be replayed.
    LinearPlugin
        .connect_finish(&ctx, back("good-code", REF))
        .await
        .unwrap_err();
    assert_eq!(gateway.created.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_start_without_a_relay_or_a_usable_address_is_refused_and_keeps_nothing() {
    let (_, base) = serve().await;
    let gateway = Gateway::new();
    let ctx = gateway.context();
    // No client id is Jian's own application, which only a relay holds.
    let blank = LinearPlugin
        .connect_start(&ctx, start(&base, json!({ "clientId": " " })))
        .await;
    assert!(
        matches!(
            blank,
            Err(jian_plugin_api::PluginError::Host(
                jian_plugin_api::HostError::RelayNotConfigured
            ))
        ),
        "{blank:?}"
    );
    let mut elsewhere = start(&base, app(&json!({})));
    elsewhere.return_to = "ftp://example.test/callback".to_owned();
    assert!(LinearPlugin.connect_start(&ctx, elsewhere).await.is_err());
    let mut wrong = start(&base, app(&json!({})));
    wrong.settings["apiBase"] = json!("not a url");
    assert!(LinearPlugin.connect_start(&ctx, wrong).await.is_err());
    assert!(gateway.pending.lock().unwrap().is_empty());
}

#[tokio::test]
async fn signing_in_again_replaces_the_secret_of_the_account_and_makes_no_second_one() {
    let (fake, base) = serve().await;
    let gateway = Gateway::new();
    let ctx = gateway.context();
    let account = AccountRef {
        id: AccountId::new("cna_acme"),
        plugin: "linear".to_owned(),
        kind: "workspace".to_owned(),
        name: "acme".to_owned(),
        config: json!({ "apiBase": base, "authBase": base }),
    };
    gateway
        .accounts
        .lock()
        .unwrap()
        .insert("cna_acme".to_owned(), (account, None));
    // An account that is not there, or is another plugin's, is not signed in to.
    let missing = LinearPlugin
        .connect_start(
            &ctx,
            start(&base, app(&json!({ "accountId": "cna_other" }))),
        )
        .await;
    assert!(missing.is_err());

    let started = LinearPlugin
        .connect_start(&ctx, start(&base, app(&json!({ "accountId": "cna_acme" }))))
        .await
        .unwrap();
    *fake.challenge.lock().unwrap() = Some(query_of(&started.open_url)["code_challenge"].clone());
    let done = LinearPlugin
        .connect_finish(&ctx, back("good-code", REF))
        .await
        .unwrap();
    assert_eq!(done.id.as_str(), "cna_acme");
    assert!(gateway.created.lock().unwrap().is_empty());
    let accounts = gateway.accounts.lock().unwrap();
    let secret = accounts["cna_acme"].1.as_deref().unwrap();
    assert!(secret.contains("lin_at_first"));
}

#[tokio::test]
async fn a_finish_with_the_wrong_state_is_refused_and_makes_no_account() {
    let (fake, base) = serve().await;
    let gateway = Gateway::new();
    let ctx = gateway.context();
    let started = LinearPlugin
        .connect_start(&ctx, start(&base, app(&json!({}))))
        .await
        .unwrap();
    *fake.challenge.lock().unwrap() = Some(query_of(&started.open_url)["code_challenge"].clone());
    let refused = LinearPlugin
        .connect_finish(&ctx, back("good-code", "not-the-state"))
        .await
        .unwrap_err();
    assert!(
        refused.to_string().contains("not started here"),
        "{refused}"
    );
    assert!(gateway.created.lock().unwrap().is_empty());
    // Linear was never asked for tokens or for the workspace.
    assert!(fake.graphql.lock().unwrap().is_empty());
    for count in [&fake.exchanges, &fake.refreshes] {
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 0);
    }
    // The attempt is spent: the right state afterwards finds nothing pending either.
    let spent = LinearPlugin
        .connect_finish(&ctx, back("good-code", REF))
        .await
        .unwrap_err();
    assert!(spent.to_string().contains("not started here"), "{spent}");
    assert_eq!(fake.exchanges.load(std::sync::atomic::Ordering::SeqCst), 0);
    assert!(gateway.created.lock().unwrap().is_empty());
}
