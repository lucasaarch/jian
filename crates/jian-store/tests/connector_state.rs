//! What the relay says about a binding, as the store keeps it: an account is found by the external
//! id its settings name, marked suspended and active again, and tenant B finds and changes none of
//! tenant A's accounts even when both are bound to the same external id.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_store::{
    ConnectorAccount, ConnectorAccountState, ConnectorScope, Database, NewConnectorAccount,
};
use jian_testkit::{Side, TestDb, TwoTenants};
use serde_json::{Value, json};

async fn account(db: &Database, side: &Side, plugin: &str, config: Value) -> ConnectorAccount {
    db.create_connector_account(
        &side.ctx,
        &NewConnectorAccount {
            unique_name: false,
            plugin: plugin.to_owned(),
            kind: "installation".to_owned(),
            name: "acme".to_owned(),
            scope: ConnectorScope::Shared,
            config,
        },
        None,
    )
    .await
    .unwrap()
}

fn ids(accounts: &[ConnectorAccount]) -> Vec<String> {
    accounts.iter().map(|a| a.id.to_string()).collect()
}

#[tokio::test]
async fn an_account_is_found_by_its_external_id_and_suspended_and_revived() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let a = &sides.a;
    let bound = account(db, a, "github", json!({ "externalId": "42" })).await;
    let twice = account(db, a, "github", json!({ "externalId": "42" })).await;
    account(db, a, "github", json!({ "externalId": "43" })).await;
    account(db, a, "linear", json!({ "externalId": "42" })).await;
    account(db, a, "github", json!({})).await;
    assert_eq!(bound.state, ConnectorAccountState::Active);

    let found = db
        .connector_accounts_by_external_id(&a.ctx, "github", "42")
        .await
        .unwrap();
    assert_eq!(ids(&found), ids(&[bound.clone(), twice]));

    let suspended = ConnectorAccountState::Suspended;
    assert!(
        db.set_connector_account_state(&a.ctx, &bound.id, suspended)
            .await
            .unwrap()
    );
    let read = db.connector_account(&a.ctx, &bound.id).await.unwrap();
    assert_eq!(read.unwrap().state, suspended);
    // The same signal again is harmless.
    assert!(
        db.set_connector_account_state(&a.ctx, &bound.id, suspended)
            .await
            .unwrap()
    );
    assert!(
        db.set_connector_account_state(&a.ctx, &bound.id, ConnectorAccountState::Active)
            .await
            .unwrap()
    );
    let read = db.connector_account(&a.ctx, &bound.id).await.unwrap();
    assert_eq!(read.unwrap().state, ConnectorAccountState::Active);
    test.stop().await;
}

#[tokio::test]
async fn tenant_b_finds_and_suspends_nothing_of_tenant_a_bound_to_the_same_external_id() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let config = json!({ "externalId": "42" });
    let a_account = account(db, &sides.a, "github", config.clone()).await;
    let b_account = account(db, &sides.b, "github", config).await;
    for (actor, victim) in sides.crossings() {
        let (own, theirs) = if actor.id == sides.a.id {
            (&a_account, &b_account)
        } else {
            (&b_account, &a_account)
        };
        let found = db
            .connector_accounts_by_external_id(&actor.ctx, "github", "42")
            .await
            .unwrap();
        assert_eq!(ids(&found), ids(std::slice::from_ref(own)));

        assert!(
            !db.set_connector_account_state(
                &actor.ctx,
                &theirs.id,
                ConnectorAccountState::Suspended
            )
            .await
            .unwrap()
        );
        let read = db.connector_account(&victim.ctx, &theirs.id).await.unwrap();
        assert_eq!(read.unwrap().state, ConnectorAccountState::Active);
    }
    test.stop().await;
}
