//! What an agent chose about a connector account, against a real Postgres: that it is kept, that
//! only an account the agent reaches can be chosen about, that it goes with the account, and that
//! one tenant reaches nothing of the other's.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_core::Visibility;
use jian_store::{
    AgentId, ConnectorAccount, ConnectorAccountId, ConnectorScope, Database, NewAgent,
    NewConnectorAccount, StoreError, Viewer,
};
use jian_testkit::{Side, TestDb, TwoTenants};
use serde_json::json;

fn admin(side: &Side) -> Viewer {
    Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    }
}

async fn agent(db: &Database, side: &Side) -> AgentId {
    db.create_agent(
        &side.ctx,
        &admin(side),
        &NewAgent {
            name: "bot".to_owned(),
            description: String::new(),
            role: None,
            instructions: String::new(),
            avatar: None,
            visibility: Visibility::Workspace,
            viewers: Vec::new(),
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
        &admin(side),
        &NewConnectorAccount {
            plugin: "echo".to_owned(),
            kind: "token".to_owned(),
            name: name.to_owned(),
            scope,
            config: json!({}),
        },
        None,
    )
    .await
    .unwrap()
}

fn tools(names: &[&str]) -> Vec<String> {
    names.iter().map(|n| (*n).to_owned()).collect()
}

#[tokio::test]
async fn a_choice_is_kept_per_agent_and_each_part_leaves_the_other_alone() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let (a, b) = (agent(db, &side).await, agent(db, &side).await);
    let docs = account(db, &side, "docs", ConnectorScope::Shared).await;

    // Nobody chose: no rows, which a run reads as on with every tool.
    assert!(
        db.agent_connector_choices(&side.ctx, &a)
            .await
            .unwrap()
            .is_empty()
    );

    let list = tools(&["look", "look", "read"]);
    assert!(
        db.set_agent_connector_tools(&side.ctx, &a, &docs.id, Some(&list))
            .await
            .unwrap()
    );
    assert!(
        db.set_agent_connector_enabled(&side.ctx, &a, &docs.id, false)
            .await
            .unwrap()
    );
    let mine = db.agent_connector_choices(&side.ctx, &a).await.unwrap();
    assert_eq!(mine.len(), 1);
    assert!(!mine[0].enabled);
    // Without the repeat, and kept while it is off.
    assert_eq!(mine[0].tools, Some(tools(&["look", "read"])));

    // On again leaves the tools; all tools leaves it off.
    db.set_agent_connector_enabled(&side.ctx, &a, &docs.id, true)
        .await
        .unwrap();
    db.set_agent_connector_tools(&side.ctx, &a, &docs.id, None)
        .await
        .unwrap();
    let again = db.agent_connector_choices(&side.ctx, &a).await.unwrap();
    assert!(again[0].enabled && again[0].tools.is_none());

    // The other agent is untouched.
    assert!(
        db.agent_connector_choices(&side.ctx, &b)
            .await
            .unwrap()
            .is_empty()
    );
    test.stop().await;
}

#[tokio::test]
async fn an_agent_chooses_only_about_an_account_it_reaches() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let (a, b) = (agent(db, &side).await, agent(db, &side).await);
    let only_a = account(db, &side, "mine", ConnectorScope::Agents(vec![a.clone()])).await;

    assert!(
        !db.set_agent_connector_enabled(&side.ctx, &b, &only_a.id, false)
            .await
            .unwrap()
    );
    assert!(
        !db.set_agent_connector_tools(&side.ctx, &b, &only_a.id, Some(&tools(&["x"])))
            .await
            .unwrap()
    );
    let never = ConnectorAccountId::new("cna_never");
    assert!(
        !db.set_agent_connector_enabled(&side.ctx, &a, &never, false)
            .await
            .unwrap()
    );
    assert!(
        db.agent_connector_choices(&side.ctx, &b)
            .await
            .unwrap()
            .is_empty()
    );
    test.stop().await;
}

#[tokio::test]
async fn a_choice_is_limited_and_goes_with_its_account() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let a = agent(db, &side).await;
    let docs = account(db, &side, "docs", ConnectorScope::Shared).await;

    for bad in [tools(&[" "]), vec!["x".repeat(129)]] {
        let refused = db
            .set_agent_connector_tools(&side.ctx, &a, &docs.id, Some(&bad))
            .await;
        assert!(matches!(refused, Err(StoreError::InvalidWorkspace(_))));
    }
    let many: Vec<String> = (0..501).map(|n| format!("tool_{n}")).collect();
    assert!(matches!(
        db.set_agent_connector_tools(&side.ctx, &a, &docs.id, Some(&many))
            .await,
        Err(StoreError::InvalidWorkspace(_))
    ));

    db.set_agent_connector_enabled(&side.ctx, &a, &docs.id, false)
        .await
        .unwrap();
    db.delete_connector_account(&side.ctx, &admin(&side), &docs.id)
        .await
        .unwrap();
    assert!(
        db.agent_connector_choices(&side.ctx, &a)
            .await
            .unwrap()
            .is_empty()
    );
    test.stop().await;
}

#[tokio::test]
async fn the_choices_of_the_other_tenant_are_out_of_reach() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let tenants = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    for (actor, victim) in tenants.crossings() {
        let theirs_agent = agent(db, victim).await;
        let theirs = account(db, victim, "docs", ConnectorScope::Shared).await;
        db.set_agent_connector_enabled(&victim.ctx, &theirs_agent, &theirs.id, false)
            .await
            .unwrap();

        // The actor names the victim's agent and account, in its own workspace: nothing there.
        assert!(
            !db.set_agent_connector_enabled(&actor.ctx, &theirs_agent, &theirs.id, true)
                .await
                .unwrap()
        );
        assert!(
            !db.set_agent_connector_tools(&actor.ctx, &theirs_agent, &theirs.id, None)
                .await
                .unwrap()
        );
        assert!(
            db.agent_connector_choices(&actor.ctx, &theirs_agent)
                .await
                .unwrap()
                .is_empty()
        );
        // And the victim's choice is as it was.
        let kept = db
            .agent_connector_choices(&victim.ctx, &theirs_agent)
            .await
            .unwrap();
        assert_eq!(kept.len(), 1);
        assert!(!kept[0].enabled);
    }
    test.stop().await;
}
