//! The migration that leaves a vendor one active account, whatever its mode: where a key and a
//! subscription were both active, the subscription stays, so nobody starts paying per token.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use jian_store::Migrations;
use support::{Server, exec, id, migrator, platform_migrator, tenant, texts};

const TENANT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/migrations/tenant");

#[tokio::test]
async fn where_a_key_and_a_subscription_were_active_the_subscription_stays() {
    let server = Server::start().await;
    let mut before = Vec::new();
    for entry in std::fs::read_dir(TENANT).unwrap() {
        let name = entry.unwrap().file_name().into_string().unwrap();
        if name.as_str() < "0032" {
            let text = std::fs::read_to_string(format!("{TENANT}/{name}")).unwrap();
            before.push((name, text));
        }
    }
    before.sort();
    let files: Vec<(&str, &str)> = before
        .iter()
        .map(|(name, text)| (name.as_str(), text.as_str()))
        .collect();
    let old = server.connect().await.with_migrations(Migrations::new(
        platform_migrator().await,
        migrator(server.dir.path(), "tenant-before", &files).await,
    ));
    old.migrate().await.unwrap();
    let alpha = tenant(&old, "alpha").await;
    // Both active for one vendor; only a key for another; a subscription that is off for a third.
    exec(
        &old,
        &alpha,
        "INSERT INTO provider_accounts (id, provider, mode, label, active) VALUES \
         ('both_key', 'anthropic', 'api', 'a', true), \
         ('both_plan', 'anthropic', 'subscription', 'b', true), \
         ('only_key', 'groq', 'api', 'c', true), \
         ('on_key', 'openai', 'api', 'd', true), \
         ('off_plan', 'openai', 'subscription', 'e', false)",
    )
    .await;
    old.close().await.unwrap();

    let new = server.connect().await;
    new.migrate().await.unwrap();
    let alpha = new.tenant(id("alpha")).await.unwrap();
    let active = texts(
        &new,
        &alpha,
        "SELECT id FROM provider_accounts WHERE active ORDER BY id",
    )
    .await;
    assert_eq!(active, ["both_plan", "on_key", "only_key"]);
    // Nothing is lost: the key that was turned off is still there to turn on.
    let all = texts(&new, &alpha, "SELECT id FROM provider_accounts").await;
    assert_eq!(all.len(), 5);
    new.close().await.unwrap();
    server.stop().await;
}
