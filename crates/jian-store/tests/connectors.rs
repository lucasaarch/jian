//! Connector accounts against a real Postgres: which agents reach one, that the home sees and
//! changes every one, where its secret lives, that tenant B reaches nothing of tenant A's, and that the import of
//! the old MCP servers can repeat.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_store::secrets::Secret;
use jian_store::{
    AccountId, AgentId, ConnectorAccount, ConnectorAccountId, ConnectorAccountPatch,
    ConnectorScope, Database, ImportOutcome, LegacyConnector, NewAgent, NewConnectorAccount,
    StoreError, connector_secret_owner,
};
use jian_testkit::{Side, TestDb, TwoTenants};
use serde_json::json;

const TOKEN: &str = "ghp_synthetic_token_for_tests";

fn by(side: &Side, who: &str) -> AccountId {
    match who {
        "admin" => &side.admin,
        "member" => &side.member,
        _ => &side.peer,
    }
    .account_id
    .clone()
}

async fn agent(db: &Database, side: &Side) -> AgentId {
    db.create_agent(
        &side.ctx,
        &by(side, "admin"),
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
    by: &str,
    name: &str,
    scope: ConnectorScope,
) -> ConnectorAccount {
    db.create_connector_account(
        &side.ctx,
        &self::by(side, by),
        &NewConnectorAccount {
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
    account(&test.db, &side, "admin", "everyone", ConnectorScope::Shared).await;
    let only_a = account(
        &test.db,
        &side,
        "admin",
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
    account(&test.db, &side, "admin", "shared", ConnectorScope::Shared).await;
    account(
        &test.db,
        &side,
        "admin",
        "of-open",
        ConnectorScope::Agents(vec![open.clone()]),
    )
    .await;
    let mine = account(&test.db, &side, "member", "mine", ConnectorScope::Shared).await;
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
    let made = account(&test.db, &side, "admin", "docs", ConnectorScope::Shared).await;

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
    let theirs = account(&test.db, &a, "admin", "theirs", ConnectorScope::Shared).await;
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
    let owner = side.admin.account_id.clone();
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
    let first = test
        .db
        .import_connector(&side.ctx, &owner, &legacy)
        .await
        .unwrap();
    let second = test
        .db
        .import_connector(&side.ctx, &owner, &legacy)
        .await
        .unwrap();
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
    assert_eq!(imported[0].created_by, owner);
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
