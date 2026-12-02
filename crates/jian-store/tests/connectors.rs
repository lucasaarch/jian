//! Connector accounts against a real Postgres: which agents reach one, that the home sees and
//! changes every one, where its secret lives, that tenant B reaches nothing of tenant A's, and that the import of
//! the old MCP servers can repeat.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use jian_store::secrets::Secret;
use jian_store::{
    AgentId, ConnectorAccount, ConnectorAccountId, ConnectorAccountPatch, ConnectorScope, Database,
    ImportOutcome, LegacyConnector, NewAgent, NewConnectorAccount, StoreError,
    connector_secret_owner,
};
use jian_testkit::{Side, TestDb, TwoTenants};
use serde_json::json;

const TOKEN: &str = "ghp_synthetic_token_for_tests";

async fn agent(db: &Database, side: &Side) -> AgentId {
    db.create_agent(
        &side.ctx,
        &NewAgent {
            name: "bot".to_owned(),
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

async fn account(
    db: &Database,
    side: &Side,
    name: &str,
    scope: ConnectorScope,
) -> ConnectorAccount {
    db.create_connector_account(
        &side.ctx,
        &NewConnectorAccount {
            unique_name: false,
            plugin: "echo".to_owned(),
            kind: "token".to_owned(),
            name: name.to_owned(),
            scope,
            config: json!({}),
        },
        Some(&Secret::new(TOKEN)),
    )
    .await
    .unwrap()
}

async fn reached(db: &Database, side: &Side, agent: &AgentId) -> Vec<String> {
    db.agent_connector_accounts(&side.ctx, agent)
        .await
        .unwrap()
        .into_iter()
        .map(|a| a.name)
        .collect()
}

#[tokio::test]
async fn an_agent_reaches_the_shared_accounts_and_those_that_list_it() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let (a, b) = (agent(&test.db, &side).await, agent(&test.db, &side).await);
    account(&test.db, &side, "everyone", ConnectorScope::Shared).await;
    let only_a = account(
        &test.db,
        &side,
        "only-a",
        ConnectorScope::Agents(vec![a.clone()]),
    )
    .await;

    assert_eq!(reached(&test.db, &side, &a).await, ["everyone", "only-a"]);
    assert_eq!(reached(&test.db, &side, &b).await, ["everyone"]);

    // A scope change is what the next run reads.
    test.db
        .update_connector_account(
            &side.ctx,
            &only_a.id,
            &ConnectorAccountPatch {
                scope: Some(ConnectorScope::Agents(vec![b.clone()])),
                ..Default::default()
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(reached(&test.db, &side, &a).await, ["everyone"]);
    assert_eq!(reached(&test.db, &side, &b).await, ["everyone", "only-a"]);

    // Back to shared: the list is gone with it.
    let shared = test
        .db
        .update_connector_account(
            &side.ctx,
            &only_a.id,
            &ConnectorAccountPatch {
                scope: Some(ConnectorScope::Shared),
                ..Default::default()
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(shared.scope, ConnectorScope::Shared);
    assert_eq!(reached(&test.db, &side, &a).await, ["everyone", "only-a"]);
    test.stop().await;
}

#[tokio::test]
async fn the_home_sees_and_changes_every_account_and_a_scope_lists_only_its_agents() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let open = agent(&test.db, &side).await;
    account(&test.db, &side, "shared", ConnectorScope::Shared).await;
    account(
        &test.db,
        &side,
        "of-open",
        ConnectorScope::Agents(vec![open.clone()]),
    )
    .await;
    let mine = account(&test.db, &side, "mine", ConnectorScope::Shared).await;
    let seen = test
        .db
        .list_connector_accounts(&side.ctx, None, 50)
        .await
        .unwrap();
    let names: Vec<_> = seen.items.into_iter().map(|a| a.name).collect();
    assert_eq!(names, ["shared", "of-open", "mine"]);

    let renamed = test
        .db
        .update_connector_account(
            &side.ctx,
            &mine.id,
            &ConnectorAccountPatch {
                name: Some("new".to_owned()),
                ..Default::default()
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(renamed.name, "new");

    // A scope may list only agents of the home.
    let refused = test
        .db
        .update_connector_account(
            &side.ctx,
            &mine.id,
            &ConnectorAccountPatch {
                scope: Some(ConnectorScope::Agents(vec![AgentId::new("agt_never")])),
                ..Default::default()
            },
        )
        .await;
    assert!(matches!(refused, Err(StoreError::InvalidWorkspace(_))));
    assert!(
        test.db
            .delete_connector_account(&side.ctx, &mine.id)
            .await
            .unwrap()
    );
    test.stop().await;
}

#[tokio::test]
async fn the_secret_lives_in_the_vault_and_goes_with_the_account() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let made = account(&test.db, &side, "docs", ConnectorScope::Shared).await;

    // Not in the row the API reads, nor in anything the account carries.
    assert!(!format!("{made:?}").contains(TOKEN));
    let secret = test
        .db
        .connector_account_secret(&side.ctx, &made.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(secret.expose(), TOKEN);
    assert!(
        test.db
            .vault()
            .read(&side.ctx, &connector_secret_owner(&made.id))
            .await
            .unwrap()
            .is_some()
    );

    assert!(
        test.db
            .delete_connector_account(&side.ctx, &made.id)
            .await
            .unwrap()
    );
    assert!(
        test.db
            .connector_account_secret(&side.ctx, &made.id)
            .await
            .unwrap()
            .is_none()
    );
    test.stop().await;
}

#[tokio::test]
async fn tenant_b_reaches_nothing_of_tenant_a() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (a, b) = (sides.a, sides.b);
    let theirs = account(&test.db, &a, "theirs", ConnectorScope::Shared).await;
    let b_agent = agent(&test.db, &b).await;

    // B's agent reaches none of A's shared accounts, and B's admin sees, changes, deletes nothing.
    assert!(reached(&test.db, &b, &b_agent).await.is_empty());
    let list = test
        .db
        .list_connector_accounts(&b.ctx, None, 50)
        .await
        .unwrap();
    assert!(list.items.is_empty());
    assert!(
        test.db
            .connector_account(&b.ctx, &theirs.id)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        !test
            .db
            .delete_connector_account(&b.ctx, &theirs.id)
            .await
            .unwrap()
    );
    assert!(
        test.db
            .connector_account_secret(&b.ctx, &theirs.id)
            .await
            .unwrap()
            .is_none()
    );
    // A's account is still whole.
    assert!(
        test.db
            .connector_account_secret(&a.ctx, &theirs.id)
            .await
            .unwrap()
            .is_some()
    );
    test.stop().await;
}

#[tokio::test]
async fn importing_the_old_mcp_servers_twice_writes_one_shared_account_and_one_secret() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let legacy = LegacyConnector {
        name: "docs".to_owned(),
        server: json!({"url": "https://docs.example.test/mcp"}),
        created_at: "2025-01-02T03:04:05Z".to_owned(),
        updated_at: "2025-01-02T03:04:05Z".to_owned(),
    };

    // The `secrets` import left the token under the old owner name; the account has none yet.
    test.db
        .vault()
        .put(&side.ctx, "mcp:docs", &Secret::new(TOKEN))
        .await
        .unwrap();
    let first = test.db.import_connector(&side.ctx, &legacy).await.unwrap();
    let second = test.db.import_connector(&side.ctx, &legacy).await.unwrap();
    assert_eq!(
        (first, second),
        (ImportOutcome::Imported, ImportOutcome::AlreadyThere)
    );

    let page = test
        .db
        .list_connector_accounts(&side.ctx, None, 50)
        .await
        .unwrap();
    let imported: Vec<&ConnectorAccount> =
        page.items.iter().filter(|a| a.plugin == "mcp").collect();
    assert_eq!(imported.len(), 1);
    assert_eq!(imported[0].scope, ConnectorScope::Shared);
    assert_eq!(imported[0].name, "docs");
    let id: &ConnectorAccountId = &imported[0].id;
    assert_eq!(
        test.db
            .connector_account_secret(&side.ctx, id)
            .await
            .unwrap()
            .unwrap()
            .expose(),
        TOKEN
    );
    test.stop().await;
}

fn named(plugin: &str, name: &str, unique_name: bool) -> NewConnectorAccount {
    NewConnectorAccount {
        unique_name,
        plugin: plugin.to_owned(),
        kind: "token".to_owned(),
        name: name.to_owned(),
        scope: ConnectorScope::Shared,
        config: json!({}),
    }
}

async fn make(
    db: &Database,
    side: &Side,
    new: NewConnectorAccount,
) -> Result<ConnectorAccount, StoreError> {
    db.create_connector_account(&side.ctx, &new, None).await
}

#[tokio::test]
async fn a_plugin_that_asks_for_unique_names_gets_them_and_others_may_repeat() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let two = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    let made = |side, plugin, name, unique| make(db, side, named(plugin, name, unique));

    made(&two.a, "one", "Acme", true).await.unwrap();
    assert!(matches!(
        made(&two.a, "one", "ACME", true).await,
        Err(StoreError::Conflict(_))
    ));
    // Another plugin's, another tenant's, and a plugin that does not ask: repeats are fine.
    made(&two.a, "two", "Acme", true).await.unwrap();
    made(&two.b, "one", "Acme", true).await.unwrap();
    made(&two.a, "free", "docs", false).await.unwrap();
    made(&two.a, "free", "docs", false).await.unwrap();

    // A rename is checked against the plugin's other accounts, and not against itself.
    let spare = made(&two.a, "one", "Spare", true).await.unwrap();
    let rename = |name: &str| ConnectorAccountPatch {
        name: Some(name.to_owned()),
        unique_name: true,
        ..Default::default()
    };
    assert!(matches!(
        db.update_connector_account(&two.a.ctx, &spare.id, &rename("acme"))
            .await,
        Err(StoreError::Conflict(_))
    ));
    db.update_connector_account(&two.a.ctx, &spare.id, &rename("SPARE"))
        .await
        .unwrap()
        .unwrap();

    // Two requests for one new name at once: one wins, the other is a conflict.
    let (x, y) = tokio::join!(
        made(&two.a, "one", "Racer", true),
        made(&two.a, "one", "racer", true)
    );
    assert_eq!(usize::from(x.is_ok()) + usize::from(y.is_ok()), 1);
    test.stop().await;
}

#[tokio::test]
async fn changes_to_an_accounts_settings_read_the_latest_and_take_turns() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let made = account(&test.db, &side, "keys", ConnectorScope::Shared).await;
    let add = |key: &'static str| {
        let (db, ctx, id) = (&test.db, &side.ctx, &made.id);
        async move {
            db.change_connector_config::<()>(ctx, id, |current| {
                let mut next = current.clone();
                next[key] = json!(true);
                Ok(next)
            })
            .await
            .unwrap()
            .unwrap()
            .unwrap()
        }
    };
    tokio::join!(add("a"), add("b"), add("c"), add("d"));
    let stored = test
        .db
        .connector_account(&side.ctx, &made.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        stored.config,
        json!({ "a": true, "b": true, "c": true, "d": true })
    );

    // A refusal from the change leaves the settings as they were.
    let refused = test
        .db
        .change_connector_config(&side.ctx, &made.id, |_| Err("no"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(refused.unwrap_err(), "no");
    let after = test
        .db
        .connector_account(&side.ctx, &made.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(after.config, stored.config);
    // An account that is not there is nothing to change.
    assert!(
        test.db
            .change_connector_config::<()>(
                &side.ctx,
                &ConnectorAccountId::new("cna_missing"),
                |c| { Ok(c.clone()) }
            )
            .await
            .unwrap()
            .is_none()
    );
    test.stop().await;
}
