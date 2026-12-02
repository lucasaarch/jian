//! Migrations against a real Postgres, with fixture migrations written to a scratch folder.

// Helpers here are not `#[test]` functions, so clippy's tests-may-unwrap does not reach them.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod support;

use std::path::Path;

use jian_store::{Database, Migrations, StoreError};
use sqlx::migrate::Migrator;
use support::{Server, exec, id, migrator, platform_migrator, tenant, texts};

const ITEMS: (&str, &str) = ("0001_items.sql", "CREATE TABLE items (name text NOT NULL);");
const COLOUR: (&str, &str) = (
    "0002_colour.sql",
    "ALTER TABLE items ADD COLUMN colour text DEFAULT 'none';",
);

/// A database whose tenants migrate with `files`, under the real platform migrations.
async fn database(server: &Server, name: &str, files: &[(&str, &str)]) -> Database {
    server.connect().await.with_migrations(Migrations::new(
        platform_migrator().await,
        migrator(server.dir.path(), name, files).await,
    ))
}

#[tokio::test]
async fn a_new_migration_is_applied_and_the_data_is_still_there() {
    let server = Server::start().await;
    let db = database(&server, "v1", &[ITEMS]).await;
    db.migrate().await.unwrap();
    let alpha = tenant(&db, "alpha").await;
    exec(&db, &alpha, "INSERT INTO items VALUES ('pen')").await;

    // The next release ships one more migration.
    let db = db.with_migrations(Migrations::new(
        platform_migrator().await,
        migrator(server.dir.path(), "v2", &[ITEMS, COLOUR]).await,
    ));
    let report = db.migrate().await.unwrap();
    assert_eq!(report.migrated, [id("alpha")]);
    assert!(report.failed.is_empty());
    assert_eq!(
        texts(&db, &alpha, "SELECT name || '/' || colour FROM items").await,
        ["pen/none"]
    );
    // Starting again with nothing new changes nothing.
    assert!(db.migrate().await.unwrap().failed.is_empty());
    assert_eq!(texts(&db, &alpha, "SELECT name FROM items").await, ["pen"]);

    // A tenant made now gets every migration, in order.
    let beta = tenant(&db, "beta").await;
    assert_eq!(
        texts(
            &db,
            &beta,
            "SELECT version::text FROM _sqlx_migrations ORDER BY version"
        )
        .await,
        ["1", "2"]
    );
    db.close().await.unwrap();
    server.stop().await;
}

#[tokio::test]
async fn a_migration_changed_after_it_was_applied_is_refused_and_says_which() {
    let server = Server::start().await;
    let db = database(&server, "v1", &[ITEMS]).await;
    db.migrate().await.unwrap();
    let alpha = tenant(&db, "alpha").await;
    exec(&db, &alpha, "INSERT INTO items VALUES ('pen')").await;

    let edited = (
        "0001_items.sql",
        "CREATE TABLE items (name text, extra int);",
    );
    let db = db.with_migrations(Migrations::new(
        platform_migrator().await,
        migrator(server.dir.path(), "edited", &[edited]).await,
    ));
    let report = db.migrate().await.unwrap();
    assert!(report.migrated.is_empty());
    let [(tenant_id, error)] = &report.failed[..] else {
        panic!("expected one failure, got {:?}", report.failed);
    };
    assert_eq!(tenant_id, &id("alpha"));
    let message = error.to_string();
    assert!(
        message.contains("alpha")
            && message.contains("migration 1")
            && message.contains("modified"),
        "{message}"
    );
    assert_eq!(texts(&db, &alpha, "SELECT name FROM items").await, ["pen"]);

    // One that was applied and is gone from the build is refused too.
    let db = db.with_migrations(Migrations::new(
        platform_migrator().await,
        migrator(server.dir.path(), "gone", &[]).await,
    ));
    let report = db.migrate().await.unwrap();
    assert!(
        report.failed[0].1.to_string().contains("missing"),
        "{:?}",
        report.failed
    );

    // The platform's are held to the same rule, and that one stops the start.
    // The later migrations stay as shipped, so only the first one is changed.
    let second = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0002_tenant_keys.sql"
    ))
    .unwrap();
    let third = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0003_api_tokens.sql"
    ))
    .unwrap();
    let fourth = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0004_slot_leases.sql"
    ))
    .unwrap();
    let fifth = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0005_jobs.sql"
    ))
    .unwrap();
    let sixth = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0006_accounts.sql"
    ))
    .unwrap();
    let seventh = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0007_invite_delivery.sql"
    ))
    .unwrap();
    let eighth = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0008_imports.sql"
    ))
    .unwrap();
    let ninth = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0009_quotas.sql"
    ))
    .unwrap();
    let tenth = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0010_github_and_links.sql"
    ))
    .unwrap();
    let eleventh = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0011_machine_minutes.sql"
    ))
    .unwrap();
    let twelfth = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/migrations/platform/0012_public_artifact_links.sql"
    ))
    .unwrap();
    let altered = migrator(
        server.dir.path(),
        "platform-edited",
        &[
            (
                "0001_tenants.sql",
                "CREATE TABLE tenants (id text PRIMARY KEY);",
            ),
            ("0002_tenant_keys.sql", &second),
            ("0003_api_tokens.sql", &third),
            ("0004_slot_leases.sql", &fourth),
            ("0005_jobs.sql", &fifth),
            ("0006_accounts.sql", &sixth),
            ("0007_invite_delivery.sql", &seventh),
            ("0008_imports.sql", &eighth),
            ("0009_quotas.sql", &ninth),
            ("0010_github_and_links.sql", &tenth),
            ("0011_machine_minutes.sql", &eleventh),
            ("0012_public_artifact_links.sql", &twelfth),
        ],
    )
    .await;
    let db = db.with_migrations(Migrations::new(
        altered,
        migrator(server.dir.path(), "v1-again", &[ITEMS]).await,
    ));
    let error = db.migrate().await.unwrap_err();
    assert!(matches!(error, StoreError::PlatformMigration(_)));
    assert!(error.to_string().contains("modified"), "{error}");
    db.close().await.unwrap();
    server.stop().await;
}

#[tokio::test]
async fn tool_approval_is_dropped_and_a_run_that_waited_on_one_ends_failed() {
    let server = Server::start().await;
    let real = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations/tenant");
    let mut shipped = std::fs::read_dir(&real)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect::<Vec<_>>();
    shipped.sort();
    // The release before: everything up to the one under test, 0017, whatever came after it.
    let under_test = shipped
        .iter()
        .position(|name| name.starts_with("0017_"))
        .unwrap();
    shipped.truncate(under_test + 1);
    let last = shipped.pop().unwrap();
    assert!(last.starts_with("0017_"), "{last}");
    let before = shipped
        .iter()
        .map(|name| {
            (
                name.clone(),
                std::fs::read_to_string(real.join(name)).unwrap(),
            )
        })
        .collect::<Vec<_>>();
    let files = before
        .iter()
        .map(|(name, sql)| (name.as_str(), sql.as_str()))
        .collect::<Vec<_>>();
    let db = database(&server, "v16", &files).await;
    db.migrate().await.unwrap();
    let alpha = tenant(&db, "alpha").await;
    exec(
        &db,
        &alpha,
        "INSERT INTO agents (id, name, visibility, created_by) \
         VALUES ('agt_1', 'A', 'workspace', 'acc')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO threads (id, kind) VALUES ('thr_1', 'dm'), ('thr_2', 'dm')",
    )
    .await;
    // thr_1 waited on a tool approval, thr_2 waits on a subagent's report.
    exec(
        &db,
        &alpha,
        "INSERT INTO runs (id, thread_id, agent_id, trigger_seq, seen_seq, state, resume) VALUES \
         ('run_1', 'thr_1', 'agt_1', 1, 1, 'waiting_approval', '{\"callId\":\"c1\"}'), \
         ('run_2', 'thr_2', 'agt_1', 1, 1, 'waiting_approval', '{\"callId\":\"c2\"}')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO run_approvals (id, run_id, call_id, tool, input, expires_at) \
         VALUES ('apr_1', 'run_1', 'c1', 'shell', '{}', now() + interval '1 hour')",
    )
    .await;

    let db = db.with_migrations(Migrations::new(
        platform_migrator().await,
        Migrator::new(real.as_path()).await.unwrap(),
    ));
    assert!(db.migrate().await.unwrap().failed.is_empty());
    assert_eq!(
        texts(
            &db,
            &alpha,
            "SELECT id || '/' || state || '/' || (resume IS NULL)::text FROM runs ORDER BY id"
        )
        .await,
        ["run_1/failed/true", "run_2/waiting/false"]
    );
    assert!(
        texts(
            &db,
            &alpha,
            "SELECT error FROM runs WHERE id = 'run_1' AND finished_at IS NOT NULL"
        )
        .await[0]
            .contains("tool approval")
    );
    assert_eq!(
        texts(
            &db,
            &alpha,
            "SELECT (to_regclass('run_approvals') IS NULL)::text"
        )
        .await,
        ["true"]
    );
    db.close().await.unwrap();
    server.stop().await;
}

#[tokio::test]
async fn proactivity_defaults_to_suggest_and_an_hourly_limit_resets_except_off() {
    let server = Server::start().await;
    let real = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations/tenant");
    let mut shipped = std::fs::read_dir(&real)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect::<Vec<_>>();
    shipped.sort();
    // The release before: everything up to the one under test, 0018, whatever came after it.
    let under_test = shipped
        .iter()
        .position(|name| name.starts_with("0018_"))
        .unwrap();
    shipped.truncate(under_test + 1);
    let last = shipped.pop().unwrap();
    assert!(last.starts_with("0018_"), "{last}");
    let before = shipped
        .iter()
        .map(|name| {
            (
                name.clone(),
                std::fs::read_to_string(real.join(name)).unwrap(),
            )
        })
        .collect::<Vec<_>>();
    let files = before
        .iter()
        .map(|(name, sql)| (name.as_str(), sql.as_str()))
        .collect::<Vec<_>>();
    let db = database(&server, "v17", &files).await;
    db.migrate().await.unwrap();
    let alpha = tenant(&db, "alpha").await;
    exec(
        &db,
        &alpha,
        "INSERT INTO agents (id, name, visibility, created_by) VALUES \
         ('agt_1', 'A', 'workspace', 'acc'), ('agt_2', 'B', 'workspace', 'acc'), \
         ('agt_3', 'C', 'workspace', 'acc')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO agent_config (agent_id, max_wakes_per_hour, max_proactive_runs_per_hour) \
         VALUES ('agt_1', 12, 0), ('agt_2', 0, 5), ('agt_3', NULL, NULL)",
    )
    .await;

    let db = db.with_migrations(Migrations::new(
        platform_migrator().await,
        Migrator::new(real.as_path()).await.unwrap(),
    ));
    assert!(db.migrate().await.unwrap().failed.is_empty());
    // A number of the hour is the default now, as every number is; whoever spent nothing (a 0) has an
    // agent that does nothing by itself, and the others are in `suggest`.
    assert_eq!(
        texts(
            &db,
            &alpha,
            "SELECT agent_id || '/' || proactivity || '/' || COALESCE(max_wakes_per_day::text, '-') \
             || '/' || COALESCE(max_proactive_runs_per_day::text, '-') \
             FROM agent_config ORDER BY agent_id"
        )
        .await,
        ["agt_1/off/-/-", "agt_2/off/-/-", "agt_3/suggest/-/-"]
    );
    db.close().await.unwrap();
    server.stop().await;
}

#[tokio::test]
async fn what_the_owner_decided_about_a_contact_becomes_a_person_and_a_pending_one_becomes_nobody()
{
    let server = Server::start().await;
    let real = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations/tenant");
    let mut shipped = std::fs::read_dir(&real)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect::<Vec<_>>();
    shipped.sort();
    // The release before: everything up to 0029 (0030 is under test; 0031 to 0045 came later).
    assert!(shipped.pop().unwrap().starts_with("0045_"));
    assert!(shipped.pop().unwrap().starts_with("0044_"));
    assert!(shipped.pop().unwrap().starts_with("0043_"));
    assert!(shipped.pop().unwrap().starts_with("0042_"));
    assert!(shipped.pop().unwrap().starts_with("0041_"));
    assert!(shipped.pop().unwrap().starts_with("0040_"));
    assert!(shipped.pop().unwrap().starts_with("0039_"));
    assert!(shipped.pop().unwrap().starts_with("0038_"));
    assert!(shipped.pop().unwrap().starts_with("0037_"));
    assert!(shipped.pop().unwrap().starts_with("0036_"));
    assert!(shipped.pop().unwrap().starts_with("0035_"));
    assert!(shipped.pop().unwrap().starts_with("0034_"));
    assert!(shipped.pop().unwrap().starts_with("0033_"));
    assert!(shipped.pop().unwrap().starts_with("0032_"));
    let later = shipped.pop().unwrap();
    assert!(later.starts_with("0031_"), "{later}");
    let last = shipped.pop().unwrap();
    assert!(last.starts_with("0030_"), "{last}");
    let before = shipped
        .iter()
        .map(|name| {
            (
                name.clone(),
                std::fs::read_to_string(real.join(name)).unwrap(),
            )
        })
        .collect::<Vec<_>>();
    let files = before
        .iter()
        .map(|(name, sql)| (name.as_str(), sql.as_str()))
        .collect::<Vec<_>>();
    let db = database(&server, "v29", &files).await;
    db.migrate().await.unwrap();
    let alpha = tenant(&db, "alpha").await;
    exec(
        &db,
        &alpha,
        "INSERT INTO agents (id, name, visibility, created_by) \
         VALUES ('agt_1', 'A', 'workspace', 'acc_1')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO channel_accounts (id, agent_id, provider, owner_address, created_by) \
         VALUES ('cha_1', 'agt_1', 'whatsapp', '999@s', 'acc_1')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO channel_contacts (account_id, address, display_name, status) VALUES \
         ('cha_1', '111@s', 'Bia', 'approved'), ('cha_1', '222@s', NULL, 'declined'), \
         ('cha_1', '333@s', 'Cai', 'pending')",
    )
    .await;

    let db = db.with_migrations(Migrations::new(
        platform_migrator().await,
        Migrator::new(real.as_path()).await.unwrap(),
    ));
    assert!(db.migrate().await.unwrap().failed.is_empty());
    assert_eq!(
        texts(
            &db,
            &alpha,
            "SELECT p.role || '/' || p.name || '/' || i.channel || ':' || i.address \
             FROM people p JOIN person_identities i ON i.person_id = p.id ORDER BY i.channel, i.address"
        )
        .await,
        [
            "creator/Creator/jian:acc_1",
            "known/Bia/whatsapp:111@s",
            "blocked/222@s/whatsapp:222@s",
            "creator/Creator/whatsapp:999@s"
        ]
    );
    // The pending one is nobody, and the old table is left as it was.
    assert_eq!(
        texts(
            &db,
            &alpha,
            "SELECT count(*)::text FROM person_identities WHERE address = '333@s'"
        )
        .await,
        ["0"]
    );
    assert_eq!(
        texts(&db, &alpha, "SELECT count(*)::text FROM channel_contacts").await,
        ["3"]
    );
    db.close().await.unwrap();
    server.stop().await;
}
