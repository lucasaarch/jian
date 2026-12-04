//! Channel accounts against a real Postgres: one number sticks to an account and an unknown sender
//! stays unknown.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_store::{AgentId, ChannelStatus, Database, NewAgent, PersonRole, Sender};
use jian_testkit::{Side, TestDb, TwoTenants};

async fn agent(db: &Database, side: &Side) -> AgentId {
    let new = NewAgent {
        name: "bot".to_owned(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: None,
    };
    db.create_agent(&side.ctx, &new).await.unwrap().id
}

#[tokio::test]
async fn the_first_number_sticks_until_the_account_is_disconnected() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let bot = agent(db, &side).await;
    let made = db
        .create_channel_account(&side.ctx, &bot, "fakechat", None)
        .await
        .unwrap();
    assert_eq!(made.status, ChannelStatus::NeedsPairing);
    // One account per agent and provider.
    assert!(
        db.create_channel_account(&side.ctx, &bot, "fakechat", None)
            .await
            .is_err()
    );

    assert!(
        db.bind_channel_address(&side.ctx, &made.id, "111@s")
            .await
            .unwrap()
    );
    assert!(
        db.bind_channel_address(&side.ctx, &made.id, "111@s")
            .await
            .unwrap()
    );
    assert!(
        !db.bind_channel_address(&side.ctx, &made.id, "222@s")
            .await
            .unwrap()
    );
    db.clear_channel_address(&side.ctx, &made.id).await.unwrap();
    assert!(
        db.bind_channel_address(&side.ctx, &made.id, "222@s")
            .await
            .unwrap()
    );
}

#[tokio::test]
async fn an_unknown_sender_stays_unknown_and_the_owner_number_is_the_creator() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let side = TwoTenants::seed(&test.db).await.a;
    let db = &test.db;
    let bot = agent(db, &side).await;
    let acct = db
        .create_channel_account(&side.ctx, &bot, "fakechat", Some("999@s"))
        .await
        .unwrap();

    // Writing never makes anyone known: asking twice finds nobody both times.
    for _ in 0..2 {
        let found = db.resolve_sender(&side.ctx, &acct, "333@s").await.unwrap();
        assert_eq!(found, Sender::Unknown);
    }
    let Sender::Person(owner) = db.resolve_sender(&side.ctx, &acct, "999@s").await.unwrap() else {
        panic!("the owner's number is the creator");
    };
    assert_eq!(owner.role, PersonRole::Creator);
}
