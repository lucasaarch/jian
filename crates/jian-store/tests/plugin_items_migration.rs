//! The migration that makes item threads and claims the same for every plugin: what the
//! per-provider tables held is in the generic ones, in the plugin's own encoding, and the old
//! tables are gone.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use jian_core::ThreadKind;
use jian_store::{
    ConnectorScope, Migrations, NewAgent, NewConnectorAccount, NewThread, PluginThreadLink,
};
use serde_json::json;
use support::{Server, exec, id, migrator, platform_migrator, tenant, texts};

const TENANT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/migrations/tenant");

#[tokio::test]
async fn the_per_provider_links_and_claims_are_copied_into_the_generic_tables() {
    let server = Server::start().await;
    let mut before = Vec::new();
    for entry in std::fs::read_dir(TENANT).unwrap() {
        let name = entry.unwrap().file_name().into_string().unwrap();
        if name.as_str() < "0049" {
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
    let agent = old
        .create_agent(
            &alpha,
            &NewAgent {
                name: "helper".to_owned(),
                description: String::new(),
                role: None,
                instructions: String::new(),
                avatar: None,
            },
        )
        .await
        .unwrap()
        .id;
    let thread = || async {
        old.create_thread(
            &alpha,
            &NewThread {
                kind: ThreadKind::Dm,
                title: None,
                agents: vec![agent.clone()],
            },
        )
        .await
        .unwrap()
        .unwrap()
        .id
    };
    let (t1, t2, t3) = (thread().await, thread().await, thread().await);
    let account = |plugin: &str, name: &str| NewConnectorAccount {
        unique_name: false,
        plugin: plugin.to_owned(),
        kind: "x".to_owned(),
        name: name.to_owned(),
        scope: ConnectorScope::Shared,
        config: json!({}),
    };
    let gh = old
        .create_connector_account(&alpha, &account("github", "gh"), None)
        .await
        .unwrap();
    let ln = old
        .create_connector_account(&alpha, &account("linear", "ln"), None)
        .await
        .unwrap();
    let rows = [
        format!(
            "INSERT INTO github_threads (thread_id, account_id, agent_id, repo, kind, number) \
             VALUES ('{t1}', '{gh}', '{agent}', 'acme/web', 'pull', 7), \
                    ('{t2}', '{gh}', '{agent}', 'acme/web', 'issue', 3)",
            gh = gh.id,
        ),
        format!(
            "INSERT INTO linear_threads (thread_id, account_id, agent_id, issue_id, identifier) \
             VALUES ('{t3}', '{ln}', '{agent}', 'iss-1', 'ENG-12')",
            ln = ln.id,
        ),
        format!(
            "INSERT INTO github_reviews (account_id, repo, pull_number, head_sha, agent_id) \
             VALUES ('{gh}', 'acme/web', 7, 'a1b2c3d', '{agent}')",
            gh = gh.id,
        ),
    ];
    for sql in rows {
        exec(&old, &alpha, String::leak(sql)).await;
    }
    old.close().await.unwrap();

    let new = server.connect().await;
    new.migrate().await.unwrap();
    let alpha = new.tenant(id("alpha")).await.unwrap();
    let links = "SELECT plugin || ' ' || kind || ' ' || item_id FROM plugin_item_threads \
                 ORDER BY plugin, kind";
    assert_eq!(
        texts(&new, &alpha, links).await,
        [
            "github issue acme/web#3",
            "github pull_request acme/web#7",
            "linear issue iss-1"
        ]
    );
    let claims = "SELECT plugin || ' ' || key FROM plugin_claims";
    assert_eq!(
        texts(&new, &alpha, claims).await,
        [format!("github review:{agent}:acme/web#7@a1b2c3d")]
    );
    // The old tables are gone, and the link is read the way the plugin writes it.
    for table in ["github_threads", "linear_threads", "github_reviews"] {
        let sql = format!("SELECT coalesce(to_regclass('{table}')::text, 'gone')");
        assert_eq!(
            texts(&new, &alpha, String::leak(sql)).await,
            ["gone"],
            "{table}"
        );
    }
    let found = new
        .plugin_threads_of(&alpha, "github", &gh.id, ("pull_request", "ACME/web#7"))
        .await
        .unwrap();
    assert_eq!(found.len(), 1);
    let _: &PluginThreadLink = &found[0];
    new.close().await.unwrap();
    server.stop().await;
}
