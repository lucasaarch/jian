//! The migration futures are `Send`, so a host can await them inside a spawned task or a
//! `Send` singleton constructor. Compile-time only: the functions are never called.

use jian_store::{Database, MigrateOptions};

fn assert_send<T: Send>(_: T) {}

#[allow(dead_code)]
fn migration_futures_are_send(db: &Database) {
    assert_send(db.migrate());
    assert_send(db.migrate_with(&MigrateOptions::default()));
    assert_send(db.schema_versions());
}

#[test]
fn compiles() {}
