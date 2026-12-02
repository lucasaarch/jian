//! Item threads and claims against a real Postgres: a claim is taken once and may be given back,
//! the threads of an item are found without regard to the case of its id, and tenant B reaches
//! nothing of tenant A's.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_core::ThreadKind;
use jian_store::{
    AgentId, ConnectorAccount, ConnectorScope, Database, NewAgent, NewConnectorAccount, NewThread,
    PluginThreadLink,
};
use jian_testkit::{Side, TestDb, TwoTenants};
use serde_json::json;

async fn agent(db: &Database, side: &Side) -> AgentId {
    db.create_agent(
        &side.ctx,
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
    .id
}

async fn account(db: &Database, side: &Side) -> ConnectorAccount {
    db.create_connector_account(
        &side.ctx,
        &NewConnectorAccount {
            unique_name: false,
            plugin: "stub".to_owned(),
            kind: "token".to_owned(),
            name: "acme".to_owned(),
            scope: ConnectorScope::Shared,
            config: json!({}),
        },
        None,
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn a_claim_is_taken_once_given_back_and_only_inside_its_workspace() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let (side, other) = (&tenants.a, &tenants.b);
    let account = account(db, side).await;
    let claim = |key: &'static str| db.claim_plugin_key(&side.ctx, "stub", &account.id, key);

    assert!(claim("review:a#1").await.unwrap());
    assert!(!claim("review:a#1").await.unwrap());
    assert!(claim("review:a#2").await.unwrap());
    // Another plugin's claim of the same key is another claim.
    assert!(
        db.claim_plugin_key(&side.ctx, "other", &account.id, "review:a#1")
            .await
            .unwrap()
    );

    db.release_plugin_key(&side.ctx, "stub", &account.id, "review:a#1")
        .await
        .unwrap();
    assert!(claim("review:a#1").await.unwrap());
    assert!(!claim("review:a#2").await.unwrap());

    // The other workspace has not this account: nothing is claimed, and what it releases is not
    // ours.
    db.claim_plugin_key(&other.ctx, "stub", &account.id, "review:a#3")
        .await
        .unwrap_err();
    db.release_plugin_key(&other.ctx, "stub", &account.id, "review:a#2")
        .await
        .unwrap();
    assert!(!claim("review:a#2").await.unwrap());
    test.stop().await;
}

#[tokio::test]
async fn the_threads_of_an_item_are_found_by_its_id_in_any_case_and_only_inside_its_workspace() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let (side, other) = (&tenants.a, &tenants.b);
    let (agent, account) = (agent(db, side).await, account(db, side).await);
    let thread = db
        .create_thread(
            &side.ctx,
            &NewThread {
                kind: ThreadKind::Dm,
                title: None,
                agents: vec![agent.clone()],
            },
        )
        .await
        .unwrap()
        .unwrap();
    db.link_plugin_thread(
        &side.ctx,
        "stub",
        &PluginThreadLink {
            thread: thread.id.clone(),
            account: account.id.clone(),
            agent: agent.clone(),
            kind: "note".to_owned(),
            item_id: "Team/Web#7".to_owned(),
        },
    )
    .await
    .unwrap();

    let found = db
        .plugin_threads_of(&side.ctx, "stub", &account.id, ("note", "team/web#7"))
        .await
        .unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!((&found[0].thread, &found[0].agent), (&thread.id, &agent));
    for (plugin, kind, id) in [
        ("other", "note", "team/web#7"),
        ("stub", "task", "team/web#7"),
        ("stub", "note", "team/web#8"),
    ] {
        let none = db
            .plugin_threads_of(&side.ctx, plugin, &account.id, (kind, id))
            .await
            .unwrap();
        assert!(none.is_empty(), "{plugin} {kind} {id}");
    }
    // The other workspace finds nothing of ours.
    let theirs = db
        .plugin_threads_of(&other.ctx, "stub", &account.id, ("note", "team/web#7"))
        .await
        .unwrap();
    assert_eq!(theirs, []);
    test.stop().await;
}
