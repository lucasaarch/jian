//! `check_platform` against a real Postgres: it reads, never migrates, and says which way the
//! platform differs from this build.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use std::path::Path;

use jian_store::{Database, Migrations, StoreError};
use sqlx::migrate::Migrator;
use support::{Server, migrator};

const PLATFORM: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/migrations/platform");
const TENANT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/migrations/tenant");
const EXTRA: (&str, &str) = ("9999_extra.sql", "CREATE TABLE extra (id int);");

/// The shipped migrations, with `extra` as one more platform migration.
async fn with_extra(server: &Server, name: &str, extra: &[(&str, &str)]) -> Migrations {
    let mut files: Vec<(String, String)> = std::fs::read_dir(PLATFORM)
        .unwrap()
        .map(|entry| {
            let name = entry.unwrap().file_name().into_string().unwrap();
            let sql = std::fs::read_to_string(format!("{PLATFORM}/{name}")).unwrap();
            (name, sql)
        })
        .collect();
    files.extend(
        extra
            .iter()
            .map(|(n, s)| ((*n).to_owned(), (*s).to_owned())),
    );
    let files: Vec<(&str, &str)> = files
        .iter()
        .map(|(n, s)| (n.as_str(), s.as_str()))
        .collect();
    Migrations::new(
        migrator(server.dir.path(), name, &files).await,
        Migrator::new(Path::new(TENANT)).await.unwrap(),
    )
}

#[tokio::test]
async fn check_platform_is_ok_after_migrate() {
    let server = Server::start().await;
    let db = server.connect().await;
    db.migrate().await.unwrap();
    db.check_platform().await.unwrap();
    server.stop().await;
}

#[tokio::test]
async fn check_platform_reports_behind() {
    let server = Server::start().await;
    let db = server.connect().await;
    db.migrate().await.unwrap();
    let db = db.with_migrations(with_extra(&server, "plus-one", &[EXTRA]).await);
    assert!(matches!(
        db.check_platform().await,
        Err(StoreError::PlatformBehind { .. })
    ));
    server.stop().await;
}

#[tokio::test]
async fn check_platform_reports_a_database_never_migrated_as_behind() {
    let server = Server::start().await;
    let db = server.connect().await;
    assert!(matches!(
        db.check_platform().await,
        Err(StoreError::PlatformBehind { .. })
    ));
    // It only looked: nothing was created.
    assert!(matches!(
        db.check_platform().await,
        Err(StoreError::PlatformBehind { .. })
    ));
    server.stop().await;
}

#[tokio::test]
async fn check_platform_reports_ahead() {
    let server = Server::start().await;
    let newer = server
        .connect()
        .await
        .with_migrations(with_extra(&server, "plus-one", &[EXTRA]).await);
    newer.migrate().await.unwrap();
    let older: Database = server.connect().await;
    assert!(matches!(
        older.check_platform().await,
        Err(StoreError::PlatformAhead { .. })
    ));
    server.stop().await;
}
