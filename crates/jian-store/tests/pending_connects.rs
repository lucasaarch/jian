//! A pending connect against a real Postgres: it is taken once, dies after ten minutes, keeps its
//! verifier sealed, and belongs to one tenant.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_store::secrets::Secret;
use jian_store::{ConnectStatus, ConnectorAccountId, NewPendingConnect, PENDING_CONNECT_TTL};
use jian_testkit::{TestDb, TwoTenants};
use serde_json::json;
use sqlx::PgPool;

const VERIFIER: &str = "PKCE-VERIFIER-0123456789";

fn pending(account_ref: &str) -> NewPendingConnect {
    NewPendingConnect {
        plugin: "echo".to_owned(),
        account_ref: account_ref.to_owned(),
        verifier: Some(Secret::new(VERIFIER)),
        return_to: "https://jian.example.com/settings".to_owned(),
        data: json!({ "name": "ops" }),
        agents: None,
    }
}

#[tokio::test]
async fn a_pending_connect_is_taken_with_its_verifier_and_sealed_at_rest() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (db, ctx) = (&test.db, &sides.a.ctx);
    db.put_pending_connect(ctx, &pending("ref-1"))
        .await
        .unwrap();

    let pool = PgPool::connect(test.url.expose()).await.unwrap();
    let schema = sides.a.schema();
    let sealed: Vec<u8> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT verifier FROM {schema}.pending_connects WHERE account_ref = 'ref-1'"
    )))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(
        !sealed
            .windows(VERIFIER.len())
            .any(|w| w == VERIFIER.as_bytes())
    );

    let taken = db
        .take_pending_connect(ctx, "echo", "ref-1")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(taken.plugin, "echo");
    assert_eq!(taken.verifier.unwrap().expose(), VERIFIER);
    assert_eq!(taken.data, json!({ "name": "ops" }));
}

#[tokio::test]
async fn taking_a_pending_connect_twice_gives_none() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (db, ctx) = (&test.db, &sides.a.ctx);
    db.put_pending_connect(ctx, &pending("ref-1"))
        .await
        .unwrap();

    assert!(
        db.take_pending_connect(ctx, "echo", "ref-1")
            .await
            .unwrap()
            .is_some()
    );
    assert!(
        db.take_pending_connect(ctx, "echo", "ref-1")
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn a_pending_connect_expires_after_ten_minutes() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (db, ctx) = (&test.db, &sides.a.ctx);
    assert_eq!(PENDING_CONNECT_TTL.as_secs(), 600);
    db.put_pending_connect(ctx, &pending("fresh"))
        .await
        .unwrap();
    db.put_pending_connect(ctx, &pending("old")).await.unwrap();

    // The store reads the database's clock, so time is moved by moving the row's deadline: to a
    // moment just inside the ten minutes for one, just past for the other.
    let pool = PgPool::connect(test.url.expose()).await.unwrap();
    let schema = sides.a.schema();
    for (account_ref, left) in [("fresh", "1 second"), ("old", "-1 second")] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE {schema}.pending_connects SET expires_at = now() + interval '{left}' \
             WHERE account_ref = '{account_ref}'"
        )))
        .execute(&pool)
        .await
        .unwrap();
    }

    assert!(
        db.take_pending_connect(ctx, "echo", "old")
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        db.take_pending_connect(ctx, "echo", "fresh")
            .await
            .unwrap()
            .is_some()
    );

    // A fresh row is ten minutes out, not more.
    db.put_pending_connect(ctx, &pending("again"))
        .await
        .unwrap();
    let secs: f64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT extract(epoch FROM expires_at - now())::float8 FROM {schema}.pending_connects \
         WHERE account_ref = 'again'"
    )))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(secs > 590.0 && secs <= 600.0, "{secs}");
}

#[tokio::test]
async fn a_pending_connect_of_one_tenant_is_invisible_to_another() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let db = &test.db;
    db.put_pending_connect(&sides.a.ctx, &pending("ref-1"))
        .await
        .unwrap();

    assert!(
        db.take_pending_connect(&sides.b.ctx, "echo", "ref-1")
            .await
            .unwrap()
            .is_none()
    );
    // And B's attempt did not spend A's.
    assert!(
        db.take_pending_connect(&sides.a.ctx, "echo", "ref-1")
            .await
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn another_plugin_cannot_take_a_pending_connect_and_it_stays() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (db, ctx) = (&test.db, &sides.a.ctx);
    db.put_pending_connect(ctx, &pending("ref-1"))
        .await
        .unwrap();

    assert!(
        db.take_pending_connect(ctx, "mcp", "ref-1")
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        db.take_pending_connect(ctx, "echo", "ref-1")
            .await
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn the_agents_a_connect_is_for_are_kept_with_it() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (db, ctx) = (&test.db, &sides.a.ctx);
    let mut kept = pending("ref-1");
    kept.agents = Some(vec!["agt_1".to_owned(), "agt_2".to_owned()]);
    db.put_pending_connect(ctx, &kept).await.unwrap();
    db.put_pending_connect(ctx, &pending("ref-2"))
        .await
        .unwrap();

    let taken = db.take_pending_connect(ctx, "echo", "ref-1").await.unwrap();
    assert_eq!(
        taken.unwrap().agents,
        Some(vec!["agt_1".to_owned(), "agt_2".to_owned()])
    );
    let taken = db.take_pending_connect(ctx, "echo", "ref-2").await.unwrap();
    assert_eq!(taken.unwrap().agents, None);
}

#[tokio::test]
async fn taking_by_reference_alone_finds_any_plugins_connect_once() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (db, ctx) = (&test.db, &sides.a.ctx);
    db.put_pending_connect(ctx, &pending("ref-1"))
        .await
        .unwrap();

    // Not from the other tenant, and that does not spend it.
    assert!(
        db.take_pending_connect_by_ref(&sides.b.ctx, "ref-1")
            .await
            .unwrap()
            .is_none()
    );
    let taken = db
        .take_pending_connect_by_ref(ctx, "ref-1")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(taken.plugin, "echo");
    assert_eq!(taken.verifier.unwrap().expose(), VERIFIER);
    assert!(
        db.take_pending_connect_by_ref(ctx, "ref-1")
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn a_connect_reads_pending_then_how_it_ended_in_its_own_tenant_only() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let sides = TwoTenants::seed(&test.db).await;
    let (db, ctx) = (&test.db, &sides.a.ctx);
    assert_eq!(db.connect_status(ctx, "echo", "ref-1").await.unwrap(), None);
    db.put_pending_connect(ctx, &pending("ref-1"))
        .await
        .unwrap();
    db.put_pending_connect(ctx, &pending("ref-2"))
        .await
        .unwrap();
    assert_eq!(
        db.connect_status(ctx, "echo", "ref-1").await.unwrap(),
        Some(ConnectStatus::Pending)
    );
    // Another plugin's, or another tenant's, reads as nothing.
    assert_eq!(db.connect_status(ctx, "mcp", "ref-1").await.unwrap(), None);
    assert_eq!(
        db.connect_status(&sides.b.ctx, "echo", "ref-1")
            .await
            .unwrap(),
        None
    );

    db.take_pending_connect(ctx, "echo", "ref-1")
        .await
        .unwrap()
        .unwrap();
    let account = ConnectorAccountId::new("ca_1");
    db.put_connect_outcome(ctx, "echo", "ref-1", Ok(&account))
        .await
        .unwrap();
    db.take_pending_connect(ctx, "echo", "ref-2")
        .await
        .unwrap()
        .unwrap();
    db.put_connect_outcome(ctx, "echo", "ref-2", Err(&"x".repeat(5000)))
        .await
        .unwrap();
    assert_eq!(
        db.connect_status(ctx, "echo", "ref-1").await.unwrap(),
        Some(ConnectStatus::Connected(account))
    );
    let Some(ConnectStatus::Failed(why)) = db.connect_status(ctx, "echo", "ref-2").await.unwrap()
    else {
        panic!("ref-2 failed");
    };
    assert_eq!(why.chars().count(), 1000);
    assert_eq!(
        db.connect_status(&sides.b.ctx, "echo", "ref-1")
            .await
            .unwrap(),
        None
    );

    // An outcome lives as long as a pending connect, and not longer.
    let pool = PgPool::connect(test.url.expose()).await.unwrap();
    let schema = sides.a.schema();
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE {schema}.connect_outcomes SET expires_at = now() - interval '1 second' \
         WHERE account_ref = 'ref-1'"
    )))
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(db.connect_status(ctx, "echo", "ref-1").await.unwrap(), None);
}
