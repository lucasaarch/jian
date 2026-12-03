//! The key store against a real Postgres.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_relay::RelayStore;
use jian_store::TenantId;
use jian_testkit::{TestDb, sql_error_code, unique};
use sha2::{Digest as _, Sha256};
use sqlx::{AssertSqlSafe, Connection as _, PgConnection};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");

async fn relay_on(db: &TestDb) -> RelayStore {
    let store = RelayStore::connect(&db.url, 4).await.unwrap();
    store.migrate().await.unwrap();
    store
}

async fn scalar<T>(db: &TestDb, sql: &str) -> T
where
    T: for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Send + Unpin,
{
    let mut conn = PgConnection::connect(db.url.expose()).await.unwrap();
    let value = sqlx::query_scalar(AssertSqlSafe(sql.to_owned()))
        .fetch_one(&mut conn)
        .await
        .unwrap();
    conn.close().await.unwrap();
    value
}

#[tokio::test]
async fn a_key_is_stored_only_as_a_hash() {
    let db = TestDb::start(SCRATCH).await;
    let store = relay_on(&db).await;

    let (id, key) = store
        .issue_key("home", "https://home.example")
        .await
        .unwrap();

    let stored: String = scalar(&db, "SELECT hash FROM relay.keys").await;
    assert_ne!(stored, key.expose());
    assert_eq!(stored.len(), 64);
    let expected: String = Sha256::digest(key.expose().as_bytes())
        .iter()
        .fold(String::new(), |hex, byte| hex + &format!("{byte:02x}"));
    assert_eq!(stored, expected);
    let any_row_holds_it: bool = scalar(
        &db,
        &format!(
            "SELECT EXISTS (SELECT FROM relay.keys k WHERE k::text LIKE '%{}%')",
            key.expose()
        ),
    )
    .await;
    assert!(!any_row_holds_it);

    assert_eq!(store.verify_key(key.expose()).await.unwrap(), Some(id));
    assert_eq!(store.verify_key("jrk_nonsense").await.unwrap(), None);
    db.stop().await;
}

#[tokio::test]
async fn a_revoked_key_no_longer_verifies() {
    let db = TestDb::start(SCRATCH).await;
    let store = relay_on(&db).await;
    let (id, key) = store
        .issue_key("home", "https://home.example")
        .await
        .unwrap();
    let (other, other_key) = store.issue_key("lab", "https://lab.example").await.unwrap();

    assert!(store.revoke_key(&id).await.unwrap());

    assert_eq!(store.verify_key(key.expose()).await.unwrap(), None);
    assert_eq!(
        store.verify_key(other_key.expose()).await.unwrap(),
        Some(other)
    );
    assert!(!store.revoke_key(&id).await.unwrap());
    db.stop().await;
}

#[tokio::test]
async fn a_key_with_another_keys_secret_does_not_verify() {
    let db = TestDb::start(SCRATCH).await;
    let store = relay_on(&db).await;
    let (_, first) = store.issue_key("a", "https://a.example").await.unwrap();
    let (second_id, _) = store.issue_key("b", "https://b.example").await.unwrap();

    let secret = first.expose().split_once('.').unwrap().1;
    let forged = format!(
        "jrk_{}.{secret}",
        second_id.as_str().trim_start_matches("rk_")
    );

    assert_eq!(store.verify_key(&forged).await.unwrap(), None);
    db.stop().await;
}

#[tokio::test]
async fn the_relay_schema_is_separate_from_the_platform_schema() {
    let db = TestDb::start(SCRATCH).await;
    let platform_before: i64 = scalar(&db, "SELECT count(*) FROM platform._sqlx_migrations").await;
    let store = relay_on(&db).await;
    // Migrating again changes nothing.
    store.migrate().await.unwrap();

    let tables: Vec<String> = scalar(
        &db,
        "SELECT array_agg(table_schema || '.' || table_name) FROM information_schema.tables \
         WHERE table_name IN ('keys', 'bindings', '_sqlx_migrations') \
         AND table_schema IN ('relay', 'platform')",
    )
    .await;
    assert!(tables.contains(&"relay.keys".to_owned()));
    assert!(tables.contains(&"relay.bindings".to_owned()));
    assert!(tables.contains(&"relay._sqlx_migrations".to_owned()));
    assert!(tables.contains(&"platform._sqlx_migrations".to_owned()));
    assert!(!tables.contains(&"platform.keys".to_owned()));

    let platform_after: i64 = scalar(&db, "SELECT count(*) FROM platform._sqlx_migrations").await;
    assert_eq!(platform_before, platform_after);
    let relay_migrations: i64 = scalar(&db, "SELECT count(*) FROM relay._sqlx_migrations").await;
    // One row per file: every migration ran, each once, whichever task added the last one.
    let files = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/migrations"))
        .unwrap()
        .count();
    assert_eq!(relay_migrations, i64::try_from(files).unwrap());
    db.stop().await;
}

#[tokio::test]
async fn a_tenant_role_cannot_read_the_relay_schema() {
    let db = TestDb::start(SCRATCH).await;
    let store = relay_on(&db).await;
    store
        .issue_key("home", "https://home.example")
        .await
        .unwrap();
    let tenant = TenantId::parse(&format!("t{}", unique())).unwrap();
    db.db.create_tenant(&tenant).await.unwrap();
    let ctx = db.db.tenant(tenant).await.unwrap();

    // 42501: insufficient privilege.
    for sql in [
        "SELECT * FROM relay.keys",
        "SELECT * FROM relay.bindings",
        "DELETE FROM relay.keys",
        "CREATE TABLE relay.mine (id int)",
    ] {
        assert_eq!(
            sql_error_code(&db.db, &ctx, None, sql).await.as_deref(),
            Some("42501"),
            "{sql}"
        );
    }
    db.stop().await;
}

#[tokio::test]
async fn a_binding_is_listed_for_its_key_and_can_be_revoked() {
    let db = TestDb::start(SCRATCH).await;
    let store = relay_on(&db).await;
    let (key, _) = store
        .issue_key("home", "https://home.example")
        .await
        .unwrap();
    let (other, _) = store.issue_key("lab", "https://lab.example").await.unwrap();
    // G4.2 owns the write path; the rows here stand in for what it will record.
    let mut conn = PgConnection::connect(db.url.expose()).await.unwrap();
    for (id, key, external) in [("a", &key, "ext-1"), ("b", &other, "ext-1")] {
        sqlx::query(
            "INSERT INTO relay.bindings (id, key_id, tenant, provider, external_id) \
             VALUES ($1, $2, 'tenant', 'echo', $3)",
        )
        .bind(format!("rb_{}", id.repeat(32)))
        .bind(key.as_str())
        .bind(external)
        .execute(&mut conn)
        .await
        .unwrap();
    }

    let bindings = store.list_bindings(&key).await.unwrap();
    assert_eq!(bindings.len(), 1);
    assert_eq!(bindings[0].external_id, "ext-1");
    assert!(store.revoke_binding(&bindings[0].id).await.unwrap());
    assert_eq!(store.list_bindings(&key).await.unwrap().len(), 0);
    assert_eq!(store.list_bindings(&other).await.unwrap().len(), 1);
    db.stop().await;
}
