//! Migrations against a real Postgres, with fixture migrations written to a scratch folder.

// Helpers here are not `#[test]` functions, so clippy's tests-may-unwrap does not reach them.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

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

/// Copies migrations before the next release number to simulate an already-running gateway.
async fn migrations_before(source: &Path, scratch: &Path, name: &str, before: &str) -> Migrator {
    let mut files = std::fs::read_dir(source)
        .unwrap()
        .map(|entry| {
            let name = entry.unwrap().file_name().into_string().unwrap();
            let sql = std::fs::read_to_string(source.join(&name)).unwrap();
            (name, sql)
        })
        .filter(|(name, _)| name.as_str() < before)
        .collect::<Vec<_>>();
    files.sort_by(|left, right| left.0.cmp(&right.0));
    let files = files
        .iter()
        .map(|(name, sql)| (name.as_str(), sql.as_str()))
        .collect::<Vec<_>>();
    migrator(scratch, name, &files).await
}

/// Copies every migration, changing the first one to simulate an already-applied edit.
async fn migrations_with_first_edited(source: &Path, scratch: &Path, name: &str) -> Migrator {
    let mut files = std::fs::read_dir(source)
        .unwrap()
        .map(|entry| {
            let name = entry.unwrap().file_name().into_string().unwrap();
            let sql = std::fs::read_to_string(source.join(&name)).unwrap();
            (name, sql)
        })
        .collect::<Vec<_>>();
    files.sort_by(|left, right| left.0.cmp(&right.0));
    files
        .first_mut()
        .unwrap()
        .1
        .push_str("\n-- changed after applying\n");
    let files = files
        .iter()
        .map(|(name, sql)| (name.as_str(), sql.as_str()))
        .collect::<Vec<_>>();
    migrator(scratch, name, &files).await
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
async fn upgrading_shares_existing_mcp_accounts_without_moving_their_credentials() {
    use jian_store::secrets::Secret;
    use jian_store::{ConnectorScope, NewAgent, NewConnectorAccount, NewPendingConnect};
    use serde_json::json;

    let server = Server::start().await;
    let tenant_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations/tenant");
    let old = server
        .connect()
        .await
        .with_master_keys(jian_testkit::master_keys())
        .with_migrations(Migrations::new(
            platform_migrator().await,
            migrations_before(
                &tenant_path,
                server.dir.path(),
                "before-workspace-mcp",
                "0060",
            )
            .await,
        ));
    old.migrate().await.unwrap();
    let alpha = tenant(&old, "alpha").await;
    let agent = NewAgent {
        name: "Mira".into(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: None,
    };
    let a = old.create_agent(&alpha, &agent).await.unwrap();
    let b = old
        .create_agent(
            &alpha,
            &NewAgent {
                name: "Theo".into(),
                ..agent
            },
        )
        .await
        .unwrap();
    let account = |plugin: &str, scope| NewConnectorAccount {
        plugin: plugin.into(),
        kind: "http".into(),
        name: "Docs".into(),
        unique_name: false,
        scope,
        config: json!({ "url": "https://mcp.example.test/mcp" }),
    };
    let shared = old
        .create_connector_account(&alpha, &account("mcp", ConnectorScope::Shared), None)
        .await
        .unwrap();
    let secret = Secret::new("synthetic-mcp-credential");
    let scope = ConnectorScope::Agents(vec![a.id.clone()]);
    let private = old
        .create_connector_account(&alpha, &account("mcp", scope.clone()), Some(&secret))
        .await
        .unwrap();
    let native = old
        .create_connector_account(&alpha, &account("echo", scope), None)
        .await
        .unwrap();
    assert!(
        old.set_agent_connector_enabled(&alpha, &a.id, &private.id, false)
            .await
            .unwrap()
    );
    assert!(
        old.set_agent_connector_tools(&alpha, &b.id, &shared.id, Some(&[]))
            .await
            .unwrap()
    );
    assert!(
        old.set_agent_connector_enabled(&alpha, &a.id, &native.id, false)
            .await
            .unwrap()
    );
    old.put_pending_connect(
        &alpha,
        &NewPendingConnect {
            account_ref: "mcp-sign-in".into(),
            plugin: "mcp".into(),
            verifier: Some(Secret::new("synthetic-pkce-value")),
            return_to: "https://jian.example.test".into(),
            data: json!({}),
            agents: Some(vec![a.id.to_string()]),
        },
    )
    .await
    .unwrap();

    let new = old.with_migrations(Migrations::new(
        platform_migrator().await,
        Migrator::new(tenant_path.as_path()).await.unwrap(),
    ));
    let report = new.migrate().await.unwrap();
    assert!(report.failed.is_empty(), "{:?}", report.failed);
    let alpha = new.tenant(id("alpha")).await.unwrap();
    let reached = new.agent_connector_accounts(&alpha, &b.id).await.unwrap();
    assert_eq!(
        reached
            .iter()
            .map(|account| &account.id)
            .collect::<Vec<_>>(),
        [&shared.id, &private.id]
    );
    assert!(
        reached
            .iter()
            .all(|account| account.scope == ConnectorScope::Shared && account.name == "Docs")
    );
    assert_eq!(
        new.connector_account_secret(&alpha, &private.id)
            .await
            .unwrap()
            .unwrap()
            .expose(),
        secret.expose()
    );
    let choices = new.agent_connector_choices(&alpha, &a.id).await.unwrap();
    assert_eq!(choices.len(), 2);
    for account in [&private.id, &native.id] {
        assert!(
            choices
                .iter()
                .any(|choice| &choice.account == account && !choice.enabled)
        );
    }
    let choices = new.agent_connector_choices(&alpha, &b.id).await.unwrap();
    assert_eq!(choices.len(), 1);
    assert_eq!(choices[0].account, shared.id);
    assert_eq!(choices[0].tools, Some(vec![]));
    let pending = new
        .take_pending_connect(&alpha, "mcp", "mcp-sign-in")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(pending.agents, None);
    assert_eq!(pending.verifier.unwrap().expose(), "synthetic-pkce-value");
    new.close().await.unwrap();
    server.stop().await;
}

#[tokio::test]
async fn the_old_import_data_and_schema_are_removed_on_upgrade() {
    let server = Server::start().await;
    let platform_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations/platform");
    let tenant_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations/tenant");
    let old = server.connect().await.with_migrations(Migrations::new(
        migrations_before(&platform_path, server.dir.path(), "platform-before", "0016").await,
        migrations_before(&tenant_path, server.dir.path(), "tenant-before", "0055").await,
    ));
    old.migrate().await.unwrap();
    let admin = sqlx::PgPool::connect(server.url.expose()).await.unwrap();
    let imports_table: bool =
        sqlx::query_scalar("SELECT to_regclass('platform.imports') IS NOT NULL")
            .fetch_one(&admin)
            .await
            .unwrap();
    assert!(imports_table);
    let alpha = tenant(&old, "alpha").await;
    exec(
        &old,
        &alpha,
        "INSERT INTO threads (id, kind, legacy_id) \
         VALUES ('thr_old', 'dm', 'old-thread')",
    )
    .await;
    exec(
        &old,
        &alpha,
        "INSERT INTO messages (id, thread_id, seq, author_kind, parts, legacy_id) \
         VALUES ('msg_mixed', 'thr_old', 1, 'member', \
                 '[{\"type\":\"text\",\"text\":\"first\"}, \
                   {\"type\":\"legacy\",\"kind\":\"reaction\",\"data\":{}}, \
                   {\"type\":\"text\",\"text\":\"keep\"}]'::jsonb, 'old-message'), \
                ('msg_legacy', 'thr_old', 2, 'member', \
                 '[{\"type\":\"legacy\",\"kind\":\"attachment\",\"data\":{}}]'::jsonb, \
                 'old-message-only')",
    )
    .await;

    let new = old.with_migrations(Migrations::new(
        platform_migrator().await,
        Migrator::new(tenant_path.as_path()).await.unwrap(),
    ));
    let report = new.migrate().await.unwrap();
    assert!(report.failed.is_empty(), "{:?}", report.failed);
    let alpha = new.tenant(id("alpha")).await.unwrap();
    assert!(
        texts(
            &new,
            &alpha,
            "SELECT table_name FROM information_schema.columns \
             WHERE table_schema = current_schema() AND column_name = 'legacy_id'",
        )
        .await
        .is_empty()
    );
    let parts = texts(
        &new,
        &alpha,
        "SELECT parts::text FROM messages ORDER BY seq",
    )
    .await;
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&parts[0]).unwrap(),
        serde_json::json!([
            {"type": "text", "text": "first"},
            {"type": "text", "text": "keep"}
        ])
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&parts[1]).unwrap(),
        serde_json::json!([])
    );

    let imports_table: bool =
        sqlx::query_scalar("SELECT to_regclass('platform.imports') IS NOT NULL")
            .fetch_one(&admin)
            .await
            .unwrap();
    assert!(!imports_table);
    admin.close().await;
    new.close().await.unwrap();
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

    // Platform migrations are held to the same rule, and that one stops the start.
    let platform_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations/platform");
    let altered =
        migrations_with_first_edited(&platform_path, server.dir.path(), "platform-edited").await;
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
    // The release before: everything up to the one under test, 0030, whatever came after it.
    let under_test = shipped
        .iter()
        .position(|name| name.starts_with("0030_"))
        .unwrap();
    shipped.truncate(under_test + 1);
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

/// What a one-owner home has no use for: every table and column of people, accounts, grants and
/// who-may-see-what.
#[tokio::test]
async fn migrations_drop_every_multi_user_and_account_object() {
    const PLATFORM_TABLES: [&str; 6] = [
        "accounts",
        "credentials",
        "members",
        "invites",
        "login_states",
        "login_links",
    ];
    const TENANT_TABLES: [&str; 4] = [
        "agent_viewers",
        "project_viewers",
        "member_grants",
        "artifact_members",
    ];
    const TENANT_COLUMNS: [(&str, &str); 20] = [
        ("agents", "visibility"),
        ("agents", "created_by"),
        ("projects", "visibility"),
        ("projects", "created_by"),
        ("schedules", "created_by"),
        ("channel_accounts", "created_by"),
        ("connector_accounts", "created_by"),
        ("skills", "created_by"),
        ("skills", "updated_by"),
        ("skill_versions", "authored_by"),
        ("artifact_folders", "created_by"),
        ("project_files", "uploaded_by"),
        ("attachments", "uploaded_by"),
        ("runs", "started_by"),
        ("messages", "author_account"),
        ("artifacts", "created_by_account"),
        ("artifacts", "owner_member"),
        ("thread_participants", "account_id"),
        ("threads", "created_by"),
        ("objectives", "set_by"),
    ];
    let server = Server::start().await;
    let db = server.connect().await;
    db.migrate().await.unwrap();
    tenant(&db, "alpha").await;
    let pool = sqlx::PgPool::connect(server.url.expose()).await.unwrap();

    let left_tables: Vec<String> = sqlx::query_scalar(
        "SELECT table_schema::text || '.' || table_name::text FROM information_schema.tables \
         WHERE (table_schema = 'platform' AND table_name = ANY($1)) \
            OR (table_schema = 'tenant_alpha' AND table_name = ANY($2)) ORDER BY 1",
    )
    .bind(PLATFORM_TABLES.map(String::from).to_vec())
    .bind(TENANT_TABLES.map(String::from).to_vec())
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(left_tables, Vec::<String>::new());

    let mut left_columns = Vec::new();
    let mut columns = TENANT_COLUMNS
        .map(|(t, c)| (format!("tenant_alpha.{t}"), c))
        .to_vec();
    columns.push(("platform.api_tokens".to_owned(), "account_id"));
    for (table, column) in columns {
        let (schema, name) = table.split_once('.').unwrap();
        let found: Option<i32> = sqlx::query_scalar(
            "SELECT 1 FROM information_schema.columns \
             WHERE table_schema = $1 AND table_name = $2 AND column_name = $3",
        )
        .bind(schema)
        .bind(name)
        .bind(column)
        .fetch_optional(&pool)
        .await
        .unwrap();
        if found.is_some() {
            left_columns.push(format!("{table}.{column}"));
        }
    }
    assert_eq!(left_columns, Vec::<String>::new());

    // Only the public link survives among an artifact's visibilities, and a thread's people are
    // its agents and the outside contacts of a channel.
    let source = sqlx::query_scalar::<_, String>(
        "SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c \
         WHERE c.contype = 'c' \
           AND c.conrelid IN ('tenant_alpha.artifacts'::regclass, \
                              'tenant_alpha.thread_participants'::regclass) \
         ORDER BY 1",
    )
    .fetch_all(&pool)
    .await
    .unwrap()
    .join("\n");
    assert!(
        !source.contains("members") && !source.contains("workspace") && !source.contains("account"),
        "{source}"
    );
    assert!(
        source.contains("'owner'::text, 'external'::text"),
        "{source}"
    );
    db.close().await.unwrap();
    server.stop().await;
}

#[tokio::test]
async fn what_a_person_column_still_said_is_kept_without_the_person() {
    let server = Server::start().await;
    let real = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations/tenant");
    let mut shipped = std::fs::read_dir(&real)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect::<Vec<_>>();
    shipped.sort();
    let last = shipped.iter().position(|n| n.starts_with("0046_")).unwrap();
    let before = shipped[..last]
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
    let db = database(&server, "before", &files).await;
    db.migrate().await.unwrap();
    let alpha = tenant(&db, "alpha").await;
    exec(
        &db,
        &alpha,
        "INSERT INTO agents (id, name, visibility, created_by) VALUES ('agt_1', 'A', 'private', 'acc_1')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO threads (id, kind, created_by) VALUES ('thr_1', 'dm', 'acc_1'), ('thr_2', 'dm', NULL)",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO thread_participants (thread_id, account_id) VALUES ('thr_1', 'acc_1')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO thread_participants (thread_id, agent_id) VALUES ('thr_1', 'agt_1')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO messages (id, thread_id, seq, author_kind, author_account, parts) \
         VALUES ('msg_1', 'thr_1', 1, 'member', 'acc_1', '[]')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO objectives (thread_id, agent_id, text, set_by) \
         VALUES ('thr_1', 'agt_1', 'x', 'acc_1')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO artifacts (id, kind, title, created_by_account, visibility) \
         VALUES ('art_1', 'html', 'T', 'acc_1', 'workspace')",
    )
    .await;
    exec(
        &db,
        &alpha,
        "INSERT INTO artifact_versions (artifact_id, version, content, author_kind, author_id) \
         VALUES ('art_1', 1, 'c', 'member', 'acc_1')",
    )
    .await;

    let db = db.with_migrations(Migrations::new(
        platform_migrator().await,
        migrator(server.dir.path(), "after", &{
            let mut all = files.clone();
            let new = std::fs::read_to_string(real.join(&shipped[last])).unwrap();
            let new: &'static str = Box::leak(new.into_boxed_str());
            let name: &'static str = Box::leak(shipped[last].clone().into_boxed_str());
            all.push((name, new));
            all
        })
        .await,
    ));
    let report = db.migrate().await.unwrap();
    assert!(report.failed.is_empty(), "{:?}", report.failed);

    assert_eq!(
        texts(
            &db,
            &alpha,
            "SELECT id || ':' || owner_started FROM threads ORDER BY id"
        )
        .await,
        ["thr_1:true", "thr_2:false"]
    );
    assert_eq!(
        texts(&db, &alpha, "SELECT set_by_owner::text FROM objectives").await,
        ["true"]
    );
    // The member's participant row is gone; the agent's stays.
    assert_eq!(
        texts(&db, &alpha, "SELECT agent_id FROM thread_participants").await,
        ["agt_1"]
    );
    assert_eq!(
        texts(
            &db,
            &alpha,
            "SELECT author_kind || ':' || author_key FROM messages"
        )
        .await,
        ["member:member:"]
    );
    assert_eq!(
        texts(
            &db,
            &alpha,
            "SELECT visibility || ':' || (SELECT author_id IS NULL FROM artifact_versions) \
             FROM artifacts"
        )
        .await,
        ["owner:true"]
    );
    db.close().await.unwrap();
    server.stop().await;
}
