//! How a transaction is opened: scoped whole or not at all, and on a connection that is still
//! there.

// Helpers here are not `#[test]` functions, so clippy's tests-may-unwrap does not reach them.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_store::{Database, TenantCtx, TenantId};
use jian_testkit::{TestDb, unique};
use sqlx::{AssertSqlSafe, Connection as _, PgConnection};

async fn tenant(db: &Database) -> TenantCtx {
    let id = TenantId::parse(&format!("tx{}", unique())).unwrap();
    db.create_tenant(&id).await.unwrap();
    db.tenant(id).await.unwrap()
}

/// What the transaction runs as: its role, its schemas and its two limits.
async fn scope(db: &Database, ctx: &TenantCtx) -> (String, String, String, String) {
    let mut tx = db.begin(ctx).await.unwrap();
    sqlx::query_as(
        "SELECT current_user::text, current_setting('search_path'), \
         current_setting('statement_timeout'), \
         current_setting('idle_in_transaction_session_timeout')",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap()
}

#[tokio::test]
async fn a_tenants_transaction_has_its_role_its_schema_and_its_limits_and_leaves_none_behind() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let (a, b) = (tenant(&test.db).await, tenant(&test.db).await);
    // More than the pool holds, so the same connections serve both in turn.
    for _ in 0..15 {
        for ctx in [&a, &b] {
            let name = format!("tenant_{}", ctx.id());
            let (role, path, statement, idle) = scope(&test.db, ctx).await;
            assert_eq!(role, name);
            assert_eq!(path.trim_matches('"'), name);
            assert_eq!((statement.as_str(), idle.as_str()), ("30s", "1min"));
        }
    }
    test.stop().await;
}

#[tokio::test]
async fn a_role_that_cannot_be_taken_opens_no_transaction_and_spoils_no_connection() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let (gone, stays) = (tenant(&test.db).await, tenant(&test.db).await);
    let mut admin = PgConnection::connect(test.url.expose()).await.unwrap();
    let name = format!("tenant_{}", gone.id());
    sqlx::query(AssertSqlSafe(format!(
        "ALTER ROLE \"{name}\" RENAME TO \"{name}_gone\""
    )))
    .execute(&mut admin)
    .await
    .unwrap();
    for _ in 0..15 {
        let refused = test.db.begin(&gone).await;
        assert!(
            refused.is_err(),
            "a transaction without its role: {refused:?}"
        );
        let (role, ..) = scope(&test.db, &stays).await;
        assert_eq!(role, format!("tenant_{}", stays.id()));
    }
    sqlx::query(AssertSqlSafe(format!(
        "ALTER ROLE \"{name}_gone\" RENAME TO \"{name}\""
    )))
    .execute(&mut admin)
    .await
    .unwrap();
    assert_eq!(scope(&test.db, &gone).await.0, name);
    admin.close().await.unwrap();
    test.stop().await;
}

#[tokio::test]
async fn connections_the_server_closed_are_not_the_callers_to_find_out_about() {
    let test = TestDb::start(env!("CARGO_TARGET_TMPDIR")).await;
    let ctx = tenant(&test.db).await;
    // Several in the pool at once, all of them ended while they are in it.
    let (one, two, three) = tokio::join!(
        test.db.begin(&ctx),
        test.db.begin(&ctx),
        test.db.begin(&ctx)
    );
    drop((one.unwrap(), two.unwrap(), three.unwrap()));
    let mut admin = PgConnection::connect(test.url.expose()).await.unwrap();
    // A moment for the three to be put back.
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    let ended: Vec<bool> = sqlx::query_scalar(
        "SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity \
         WHERE datname = current_database() AND pid <> pg_backend_pid()",
    )
    .fetch_all(&mut admin)
    .await
    .unwrap();
    assert!(ended.len() >= 3, "{ended:?}");
    scope(&test.db, &ctx).await;
    assert!(test.db.tenant(ctx.id().clone()).await.is_ok());
    admin.close().await.unwrap();
    test.stop().await;
}
