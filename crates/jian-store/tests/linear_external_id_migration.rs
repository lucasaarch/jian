//! The migration that gives a Linear account the `externalId` every delivery is matched by: the
//! workspace it kept under another name is moved, and nothing else of any account changes.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use jian_store::{ConnectorScope, Migrations, NewConnectorAccount};
use serde_json::json;
use support::{Server, id, migrator, platform_migrator, tenant};

const TENANT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/migrations/tenant");

#[tokio::test]
async fn a_linear_accounts_workspace_becomes_its_external_id() {
    let server = Server::start().await;
    let mut before = Vec::new();
    for entry in std::fs::read_dir(TENANT).unwrap() {
        let name = entry.unwrap().file_name().into_string().unwrap();
        if name.as_str() < "0050" {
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
    let account = |plugin: &str, name: &str, config: serde_json::Value| NewConnectorAccount {
        plugin: plugin.to_owned(),
        kind: "x".to_owned(),
        name: name.to_owned(),
        scope: ConnectorScope::Shared,
        config,
        unique_name: false,
    };
    let signed_in = old
        .create_connector_account(
            &alpha,
            &account(
                "linear",
                "signed-in",
                json!({ "actorApp": true, "organizationId": "org1", "webhookUrl": "https://x.test" }),
            ),
            None,
        )
        .await
        .unwrap();
    let never = old
        .create_connector_account(
            &alpha,
            &account("linear", "never", json!({ "actorApp": false })),
            None,
        )
        .await
        .unwrap();
    // Another plugin's account with the same key is not touched.
    let other = old
        .create_connector_account(
            &alpha,
            &account("other", "other", json!({ "organizationId": "org9" })),
            None,
        )
        .await
        .unwrap();
    old.close().await.unwrap();

    let new = server.connect().await;
    new.migrate().await.unwrap();
    let alpha = new.tenant(id("alpha")).await.unwrap();
    let config = |id: &jian_store::ConnectorAccountId| {
        let id = id.clone();
        let new = &new;
        let alpha = &alpha;
        async move {
            new.connector_account(alpha, &id)
                .await
                .unwrap()
                .unwrap()
                .config
        }
    };
    assert_eq!(
        config(&signed_in.id).await,
        json!({ "actorApp": true, "externalId": "org1" })
    );
    assert_eq!(config(&never.id).await, json!({ "actorApp": false }));
    assert_eq!(config(&other.id).await, json!({ "organizationId": "org9" }));
    new.close().await.unwrap();
    server.stop().await;
}
