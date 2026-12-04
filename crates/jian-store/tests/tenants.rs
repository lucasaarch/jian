//! Tenants against a real Postgres: what one cannot reach, how they are made, deleted and saved.

// Helpers here are not `#[test]` functions, so clippy's tests-may-unwrap does not reach them.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

mod support;

use jian_store::{
    Database, DatabaseSource, DatabaseUrl, StoreError, TenantId, TenantStatus, tenant_dump_args,
};
use support::{Server, exec, failure, id, tenant, texts};

/// 42501: the error Postgres gives for a missing privilege.
const DENIED: &str = "42501";

async fn migrated(server: &Server) -> jian_store::Database {
    let db = server.connect().await;
    db.migrate().await.unwrap();
    db
}

/// The limit the crate docs state, kept here so they stay true: the wall is the role, and the
/// pool's user is behind it. The store's own SQL never says this; a user's text must never run.
#[tokio::test]
async fn the_role_can_be_left_by_sql_that_says_so_which_is_why_only_the_stores_sql_runs() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let a = tenant(&db, "alpha").await;
    tenant(&db, "beta").await;
    exec(&db, &a, "CREATE TABLE notes (body text)").await;

    let mut tx = db.begin(&a).await.unwrap();
    sqlx::query("RESET ROLE").execute(&mut *tx).await.unwrap();
    let readable = sqlx::query("SELECT id FROM platform.tenants")
        .fetch_all(&mut *tx)
        .await;
    assert!(readable.is_ok());
    // `SET ROLE` is checked against the pool's user, not the current role, so it reaches any role.
    sqlx::query("SET ROLE tenant_beta")
        .execute(&mut *tx)
        .await
        .unwrap();
    drop(tx);

    // The next transaction on the pooled connection starts from the pool user again, then
    // `begin` sets the role: nothing of the escape carries over.
    assert_eq!(
        failure(&db, &a, None, "SELECT id FROM platform.tenants")
            .await
            .as_deref(),
        Some(DENIED)
    );
    db.close().await.unwrap();
    server.stop().await;
}

#[tokio::test]
async fn creating_a_tenant_twice_changes_nothing_and_deleting_it_removes_schema_and_role() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let alpha = id("alpha");
    assert_eq!(
        db.create_tenant(&alpha).await.unwrap(),
        TenantStatus::Created
    );
    let ctx = db.tenant(alpha.clone()).await.unwrap();
    exec(&db, &ctx, "CREATE TABLE notes (body text)").await;
    exec(&db, &ctx, "INSERT INTO notes VALUES ('kept')").await;

    assert_eq!(
        db.create_tenant(&alpha).await.unwrap(),
        TenantStatus::AlreadyExisted
    );
    assert_eq!(texts(&db, &ctx, "SELECT body FROM notes").await, ["kept"]);
    assert_eq!(
        db.list_tenants().await.unwrap(),
        std::slice::from_ref(&alpha)
    );
    // The migration table is in the tenant's schema, with every migration the build ships; the
    // count is read from the files so a new migration does not break this.
    let shipped = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/migrations/tenant"))
        .unwrap()
        .count();
    let versions = texts(
        &db,
        &ctx,
        "SELECT version::text FROM _sqlx_migrations ORDER BY _sqlx_migrations.version",
    )
    .await;
    assert_eq!(
        versions,
        (1..=shipped).map(|n| n.to_string()).collect::<Vec<_>>()
    );

    // The catalog is readable by every role, so a second tenant can tell what exists.
    let beta = tenant(&db, "beta").await;
    let exists = "SELECT 'schema' FROM pg_namespace WHERE nspname = 'tenant_alpha' \
                  UNION ALL SELECT 'role' FROM pg_roles WHERE rolname = 'tenant_alpha'";
    assert_eq!(texts(&db, &beta, exists).await, ["schema", "role"]);

    db.delete_tenant(&alpha).await.unwrap();
    assert!(texts(&db, &beta, exists).await.is_empty());
    assert_eq!(db.list_tenants().await.unwrap(), [id("beta")]);
    assert!(matches!(
        db.tenant(alpha.clone()).await,
        Err(StoreError::TenantNotFound(_))
    ));
    // Deleting what is not there is not an error, and the other tenant is untouched.
    db.delete_tenant(&alpha).await.unwrap();
    assert_eq!(texts(&db, &beta, "SELECT 'up'").await, ["up"]);
    db.close().await.unwrap();
    server.stop().await;
}

#[tokio::test]
async fn a_createrole_login_can_migrate_and_delete_a_tenant() {
    let server = Server::start().await;
    let admin = sqlx::PgPool::connect(server.url.expose()).await.unwrap();
    sqlx::query("CREATE ROLE jian_store LOGIN CREATEROLE PASSWORD 'synthetic-password'")
        .execute(&admin)
        .await
        .unwrap();
    sqlx::query("ALTER DATABASE postgres OWNER TO jian_store")
        .execute(&admin)
        .await
        .unwrap();
    let (superuser, can_create_roles): (bool, bool) =
        sqlx::query_as("SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = 'jian_store'")
            .fetch_one(&admin)
            .await
            .unwrap();
    assert!(!superuser);
    assert!(can_create_roles);

    let address = server.url.expose().split_once('@').unwrap().1;
    let db = Database::open(DatabaseSource::External(DatabaseUrl::new(format!(
        "postgres://jian_store:synthetic-password@{address}"
    ))))
    .await
    .unwrap();
    db.migrate().await.unwrap();
    let tenant = id("restricted");
    db.create_tenant(&tenant).await.unwrap();

    db.delete_tenant(&tenant).await.unwrap();
    assert!(db.list_tenants().await.unwrap().is_empty());
    let (role_exists, schema_exists): (bool, bool) = sqlx::query_as(
        "SELECT EXISTS (SELECT FROM pg_roles WHERE rolname = $1), \
         EXISTS (SELECT FROM pg_namespace WHERE nspname = $1)",
    )
    .bind("tenant_restricted")
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!(!role_exists);
    assert!(!schema_exists);

    db.close().await.unwrap();
    admin.close().await;
    server.stop().await;
}

#[test]
fn only_lowercase_letters_and_digits_make_a_tenant_id() {
    for good in ["a", "local", "0", "abc123", &"a".repeat(48)] {
        assert!(TenantId::parse(good).is_ok(), "{good}");
    }
    for bad in [
        "",
        "Upper",
        "with space",
        "dash-ed",
        "under_score",
        "a\";DROP SCHEMA platform;--",
        "é",
        "new\nline",
        &"a".repeat(49),
    ] {
        assert!(
            matches!(TenantId::parse(bad), Err(StoreError::InvalidTenantId(_))),
            "{bad:?}"
        );
    }
    assert_eq!(TenantId::self_hosted().schema_name(), "tenant_local");
}

#[tokio::test]
async fn a_tenant_dump_holds_that_tenants_schema_and_no_other() {
    let server = Server::start().await;
    let db = migrated(&server).await;
    let a = tenant(&db, "alpha").await;
    let b = tenant(&db, "beta").await;
    exec(&db, &a, "CREATE TABLE notes_of_alpha (body text)").await;
    exec(&db, &b, "CREATE TABLE notes_of_beta (body text)").await;

    let bin = std::fs::read_dir(server.dir.path().join("postgres"))
        .unwrap()
        .map(|entry| entry.unwrap().path().join("bin"))
        .find(|bin| {
            bin.join(format!("pg_dump{}", std::env::consts::EXE_SUFFIX))
                .exists()
        })
        .expect("the embedded server ships pg_dump");
    let tool = |name: &str| bin.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    let dump = server.dir.path().join("alpha.dump");
    let status = std::process::Command::new(tool("pg_dump"))
        .args(tenant_dump_args(&id("alpha")))
        .arg(format!("--dbname={}", server.url.expose()))
        .arg(format!("--file={}", dump.display()))
        .status()
        .unwrap();
    assert!(status.success());
    let listing = std::process::Command::new(tool("pg_restore"))
        .arg("--list")
        .arg(&dump)
        .output()
        .unwrap();
    let listing = String::from_utf8_lossy(&listing.stdout);
    assert!(listing.contains("notes_of_alpha"), "{listing}");
    assert!(!listing.contains("notes_of_beta"), "{listing}");
    assert!(!listing.contains("tenants"), "the platform is not in it");
    db.close().await.unwrap();
    server.stop().await;
}
