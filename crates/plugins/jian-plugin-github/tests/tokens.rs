//! The installation token from a scripted relay, against a fake GitHub: minted by the relay for
//! the account's installation, cached in the vault, one renewal under concurrency, renewal before
//! it lapses on every call, a revoked token replaced once, the relay's refusals in words a person
//! can act on, and the token kept out of everything that leaves the plugin.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use std::time::Duration;

use futures_util::future::join_all;
use std::sync::Arc;

use jian_plugin_api::{
    AccountId, AccountRef, ActionRequest, AgentId, Choice, ItemRef, Plugin, PluginRegistry, Scope,
    ScopedAccount,
};
use jian_plugin_github::{GithubPlugin, KIND_LEGACY_TOKEN};
use serde_json::{Value, json};
use support::{ACCESS_PATH, INSTALLATION, TestHost, account, context, serve};

const RECONNECT: &str = "connect GitHub again";

fn issues() -> Value {
    json!([{ "number": 1, "title": "t", "state": "open", "user": { "login": "u" } }])
}

#[tokio::test]
async fn the_installation_token_comes_from_the_relay_and_is_cached() {
    let (fake, base) = serve().await;
    fake.route("GET /repos/acme/widgets/issues", 200, issues());
    let host = TestHost::new();
    let account = account("acme", "acme", &base);
    let ctx = context(&host, &account);
    let input = json!({ "repo": "acme/widgets" });
    let out = GithubPlugin
        .call(&ctx, "list_issues", &input)
        .await
        .unwrap();
    assert!(out.contains("\"number\": 1"), "{out}");
    GithubPlugin
        .call(&ctx, "list_issues", &input)
        .await
        .unwrap();

    // One relay call, for this installation; the second call was answered from the vault.
    let calls = host.relay_calls.lock().unwrap().clone();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, ACCESS_PATH);
    assert_eq!(calls[0].1["externalId"], INSTALLATION.to_string());
    // GitHub saw the relay's token on both calls.
    let seen = fake.requests("GET", "/repos/acme/widgets/issues");
    assert_eq!(seen.len(), 2);
    for request in seen {
        assert_eq!(
            request.authorization.as_deref(),
            Some("Bearer ghs_synthetic1")
        );
    }
    assert!(host.vault().contains("ghs_synthetic1"));
}

#[tokio::test]
async fn many_calls_with_a_lapsed_token_make_one_relay_request() {
    let (fake, base) = serve().await;
    fake.route("GET /repos/acme/widgets/issues", 200, issues());
    let host = TestHost::new();
    host.minting.lock().unwrap().delay = Duration::from_millis(200);
    // A token that lapsed a minute ago is in the vault.
    let lapsed = json!({
        "token": "ghs_lapsed",
        "expiresAt": jiff::Timestamp::now().as_second() - 60,
    });
    *host.secret.lock().unwrap() = Some(lapsed.to_string());
    let account = account("acme", "acme", &base);
    let ctx = context(&host, &account);
    let input = json!({ "repo": "acme/widgets" });
    let calls = (0..12).map(|_| GithubPlugin.call(&ctx, "list_issues", &input));
    for result in join_all(calls).await {
        result.unwrap();
    }
    assert_eq!(host.mints(), 1);
    assert_eq!(host.relay_calls.lock().unwrap().len(), 1);
    // Every call used that one token, and none the lapsed one.
    let tokens: std::collections::HashSet<_> = fake
        .requests("GET", "/repos/acme/widgets/issues")
        .into_iter()
        .map(|s| s.authorization)
        .collect();
    assert_eq!(tokens.len(), 1);
    assert!(!tokens.contains(&Some("Bearer ghs_lapsed".to_owned())));
}

#[tokio::test]
async fn a_token_close_to_its_end_is_renewed_on_the_next_call_not_at_the_start_of_a_run() {
    let (fake, base) = serve().await;
    fake.route("GET /repos/acme/widgets/issues", 200, issues());
    let host = TestHost::new();
    let account = account("acme", "acme", &base);
    let ctx = context(&host, &account);
    let input = json!({ "repo": "acme/widgets" });
    let call = || GithubPlugin.call(&ctx, "list_issues", &input);

    // A token that lives an hour is used again and again.
    call().await.unwrap();
    call().await.unwrap();
    assert_eq!(host.mints(), 1);

    // One with two minutes left is under the margin: each call renews before it can expire
    // in the middle of a long run.
    host.minting.lock().unwrap().ttl = 120;
    let mut credentials: Value = serde_json::from_str(&host.vault()).unwrap();
    credentials["expiresAt"] = json!(jiff::Timestamp::now().as_second() + 120);
    *host.secret.lock().unwrap() = Some(credentials.to_string());
    call().await.unwrap();
    assert_eq!(host.mints(), 2);
    call().await.unwrap();
    assert_eq!(host.mints(), 3);
}

#[tokio::test]
async fn a_revoked_token_is_replaced_once_and_the_call_goes_through() {
    let (fake, base) = serve().await;
    fake.route("GET /repos/acme/widgets/issues", 200, issues());
    let host = TestHost::new();
    let account = account("acme", "acme", &base);
    let ctx = context(&host, &account);
    let input = json!({ "repo": "acme/widgets" });
    let call = || GithubPlugin.call(&ctx, "list_issues", &input);
    call().await.unwrap();
    fake.behaviour
        .lock()
        .unwrap()
        .revoked
        .push("ghs_synthetic1".to_owned());
    call().await.unwrap();
    assert_eq!(host.mints(), 2);
}

#[tokio::test]
async fn the_token_never_leaves_in_an_answer_an_error_or_a_debug() {
    let (fake, base) = serve().await;
    // GitHub's error echoes the credential it was sent; the plugin must cut it out.
    fake.route(
        "GET /repos/acme/widgets/issues/9",
        500,
        json!({ "message": "boom ghs_synthetic1" }),
    );
    fake.route("GET /repos/acme/widgets/issues", 200, issues());
    let host = TestHost::new();
    let account = account("acme", "acme", &base);
    let ctx = context(&host, &account);
    let ok = GithubPlugin
        .call(&ctx, "list_issues", &json!({ "repo": "acme/widgets" }))
        .await
        .unwrap();
    let err = GithubPlugin
        .call(
            &ctx,
            "get_issue",
            &json!({ "repo": "acme/widgets", "number": 9 }),
        )
        .await
        .unwrap_err();
    let everything = format!("{ok}{err}{account:?}{err:?}");
    assert!(!everything.contains("ghs_"), "{everything}");
    assert!(err.0.contains("boom"), "{}", err.0);
    // The token is in the vault, which is the one place it is kept.
    assert!(host.vault().contains("ghs_synthetic1"));
}

#[tokio::test]
async fn an_installation_the_relay_no_longer_binds_asks_to_connect_again() {
    let (_, base) = serve().await;
    let host = TestHost::new();
    host.minting.lock().unwrap().refusal = Some((
        "not_bound".to_owned(),
        "installation 678 is not bound to this key and tenant".to_owned(),
    ));
    let account = account("acme", "acme", &base);
    let ctx = context(&host, &account);
    let why = GithubPlugin.prepare(&ctx).await.unwrap_err();
    assert!(why.contains("no longer installed"), "{why}");
    assert!(why.contains(RECONNECT), "{why}");
    let failed = GithubPlugin
        .call(&ctx, "list_issues", &json!({ "repo": "acme/widgets" }))
        .await
        .unwrap_err();
    assert!(failed.0.contains(RECONNECT), "{}", failed.0);
    // Nothing was stored in place of a token.
    assert!(!host.vault().contains("ghs_"));
}

#[tokio::test]
async fn a_gateway_without_a_relay_says_so() {
    let (_, base) = serve().await;
    let host = TestHost::new();
    host.minting.lock().unwrap().no_relay = true;
    let account = account("acme", "acme", &base);
    let ctx = context(&host, &account);
    let why = GithubPlugin.prepare(&ctx).await.unwrap_err();
    assert!(why.contains("Jian relay"), "{why}");
}

#[tokio::test]
async fn an_account_connected_with_a_personal_token_is_told_to_connect_again() {
    let (fake, base) = serve().await;
    fake.route("GET /repos/acme/widgets/issues", 200, issues());
    // What the token connect stored: no installation, the token as the vault's one secret.
    let host = TestHost::with_secret(&json!({ "token": "ghp_synthetic_personal" }).to_string());
    let old = AccountRef {
        id: AccountId::new("cna_pat"),
        plugin: "github".to_owned(),
        kind: "token".to_owned(),
        name: "acme".to_owned(),
        config: json!({ "login": "acme", "apiBase": base }),
    };
    assert_eq!(old.kind, KIND_LEGACY_TOKEN);
    // The registry still offers it, so the gateway gets it ready and says why it is not, rather
    // than skipping it without a word; it gives the agent no tool that could only fail.
    let registry = PluginRegistry::new().with(Arc::new(GithubPlugin));
    let scoped = [ScopedAccount {
        account: old.clone(),
        scope: Scope::Shared,
        choice: Choice::default(),
    }];
    let agent = AgentId::new("agt_any");
    assert_eq!(registry.offered(&agent, &scoped).len(), 1);
    assert!(registry.resolve(&agent, &scoped).is_empty());
    let broken = GithubPlugin.account_details(&old, None).broken.unwrap();
    assert!(broken.contains(RECONNECT), "{broken}");

    let ctx = context(&host, &old);
    let why = GithubPlugin.prepare(&ctx).await.unwrap_err();
    assert!(why.contains("connected with a token"), "{why}");
    assert!(why.contains(RECONNECT), "{why}");
    let rechecked = GithubPlugin.recheck(&ctx).await.unwrap_err();
    assert!(rechecked.contains(RECONNECT), "{rechecked}");
    let failed = GithubPlugin
        .call(&ctx, "list_issues", &json!({ "repo": "acme/widgets" }))
        .await
        .unwrap_err();
    assert!(failed.0.contains(RECONNECT), "{}", failed.0);
    let borrowed = GithubPlugin.borrow_token(&ctx).await.unwrap_err();
    assert!(borrowed.0.contains(RECONNECT), "{}", borrowed.0);
    let git = json!({ "action": "clone", "repository": "acme/widgets", "path": "w" });
    let command = GithubPlugin
        .machine_command(&ctx, "git", &git)
        .await
        .unwrap_err();
    assert!(command.0.contains(RECONNECT), "{}", command.0);
    let item = ItemRef {
        kind: "pull".to_owned(),
        id: "acme/widgets#1".to_owned(),
    };
    let named = GithubPlugin.item(&ctx, item.clone()).await.unwrap_err();
    assert!(named.0.contains(RECONNECT), "{}", named.0);
    let action = ActionRequest {
        action: "review".to_owned(),
        item,
        agent: Some(AgentId::new("agt_rev")),
        params: Value::Null,
    };
    let acted = GithubPlugin.run_action(&ctx, action).await.unwrap_err();
    assert!(acted.0.contains(RECONNECT), "{}", acted.0);
    // Nothing went out, and the old token is in no message.
    assert!(host.relay_calls.lock().unwrap().is_empty());
    assert!(fake.seen.lock().unwrap().is_empty());
    let all = format!("{why}{rechecked}{failed}{borrowed}{command}{named}{acted}");
    assert!(!all.contains("ghp_"));
}

#[tokio::test]
async fn a_recheck_mints_anew_even_with_a_fresh_token_in_the_vault() {
    let (_, base) = serve().await;
    // A token minted before the suspension, with most of its hour left.
    let kept = json!({
        "token": "ghs_before_suspension",
        "expiresAt": jiff::Timestamp::now().as_second() + 3000,
    });
    let host = TestHost::with_secret(&kept.to_string());
    let account = account("acme", "acme", &base);
    let ctx = context(&host, &account);
    // While GitHub keeps the installation suspended the relay mints nothing: the kept token
    // does not count as an answer.
    host.minting.lock().unwrap().refusal = Some((
        "provider_failed".to_owned(),
        "GitHub refused a token: the installation is suspended".to_owned(),
    ));
    let why = GithubPlugin.recheck(&ctx).await.unwrap_err();
    assert!(why.contains("suspended"), "{why}");
    assert!(host.vault().contains("ghs_before_suspension"));

    host.minting.lock().unwrap().refusal = None;
    GithubPlugin.recheck(&ctx).await.unwrap();
    assert_eq!(host.mints(), 1);
    assert!(!host.vault().contains("ghs_before_suspension"));
    assert!(host.vault().contains("ghs_synthetic1"));
}
