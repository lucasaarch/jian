//! The `platform` schema and its role, and the migrations of both kinds of schema.
//!
//! `platform` holds what belongs to the installation and not to a tenant: today the list of
//! tenants. It is owned by the `jian_platform` role, and no tenant role has a privilege on it, so
//! a tenant's transaction cannot read or write it. The import marker for data brought from the
//! old Jian will live here too.

use sqlx::{AssertSqlSafe, Postgres, Transaction};

use futures_util::{StreamExt, stream};

use crate::database::{MAX_CONNECTIONS, MAX_MIGRATION_CONNECTIONS};
use crate::schema_version::SchemaState;
use crate::{Database, MigrateOptions, MigrationReport, StoreError, TenantId};

/// The key of the transaction-scoped advisory lock every schema or role change and every
/// migration takes first (the bytes of `jianmigr`). One lock for all of it, because creating a
/// role and listing tenants are as unsafe to interleave between two gateways as two migrations.
const MIGRATION_LOCK: i64 = 0x6a69_616e_6d69_6772;

/// Run on every start, in this order, as the database's own user.
const SETUP: [&str; 5] = [
    // Under the lock, so two gateways cannot both find the role missing. The role has no login:
    // the store reaches it with `SET LOCAL ROLE`.
    "DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jian_platform') \
     THEN CREATE ROLE jian_platform NOLOGIN; END IF; END $$",
    // A user that is not a superuser needs the role granted to it to switch to it. No INHERIT:
    // the login never gains the role's rights by itself.
    "GRANT jian_platform TO CURRENT_USER WITH INHERIT FALSE, SET TRUE",
    "CREATE SCHEMA IF NOT EXISTS platform AUTHORIZATION jian_platform",
    // Every role is a member of PUBLIC, so what PUBLIC may do, a tenant may do. Postgres 15 took
    // CREATE on `public` from it, but USAGE stays: this removes it.
    "REVOKE ALL ON SCHEMA public FROM PUBLIC",
    // A temporary table lives as long as the pooled connection, so the next tenant to use that
    // connection would see it. CONNECT stays: tenants never log in, and the pool's user might
    // not own the database.
    "DO $$ BEGIN EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database()); \
     END $$",
];

impl Database {
    /// [`migrate_with`](Database::migrate_with) with the default options.
    pub async fn migrate(&self) -> Result<MigrationReport, StoreError> {
        self.migrate_with(&MigrateOptions::default()).await
    }

    /// Brings every schema to the latest migration: the platform's first, then each existing
    /// tenant's, a few at a time. Creates `platform` and its role the first time, and closes what
    /// PUBLIC may do in the database (see the crate docs).
    ///
    /// Takes a lock for the whole run, so two gateways that start together take turns instead of
    /// racing. The lock is held by one connection that stays out of the pool until the run ends;
    /// the tenants migrate on other connections, so concurrency does not weaken it: a second
    /// gateway waits for the lock before it starts any tenant. A failure in the platform's
    /// migrations is returned as an error. A failure in one tenant's is not: that tenant is left
    /// as it was, named in the report, and the others go on.
    pub async fn migrate_with(
        &self,
        options: &MigrateOptions,
    ) -> Result<MigrationReport, StoreError> {
        let lock = self.lock_migrations().await?;
        let report = self.migrate_locked(options).await;
        let released = lock.commit().await;
        let report = report?;
        released.map_err(StoreError::query("release the migration lock"))?;
        Ok(report)
    }

    async fn migrate_locked(
        &self,
        options: &MigrateOptions,
    ) -> Result<MigrationReport, StoreError> {
        let concurrency = options.concurrency.clamp(1, MAX_MIGRATION_CONNECTIONS);
        // Schemas are about to change, so what was verified no longer holds.
        self.verified.clear();
        self.migrate_platform().await?;
        let tenants = self.list_tenants().await?;
        let mut report = MigrationReport::default();
        let mut results: Vec<_> = stream::iter(tenants.iter().cloned())
            .map(|tenant| async move {
                let result = self.migrate_tenant(&tenant).await;
                (tenant, result)
            })
            .buffer_unordered(concurrency)
            .collect()
            .await;
        results.sort_by(|(a, _), (b, _)| a.cmp(b));
        for (tenant, result) in results {
            match result {
                Ok(()) => report.migrated.push(tenant),
                Err(error) => {
                    tracing::error!(%tenant, %error, "tenant migration failed; the tenant is unchanged");
                    report.failed.push((tenant, error));
                }
            }
        }
        for (tenant, version) in tenants
            .iter()
            .zip(self.versions_of(&tenants, concurrency).await)
        {
            match version {
                Ok(version) => {
                    if version.state() == SchemaState::Current {
                        self.verified.insert(tenant);
                    }
                    report.versions.push(version);
                }
                Err(error) => tracing::warn!(%tenant, %error, "cannot read the tenant's version"),
            }
        }
        Ok(report)
    }

    /// Whether `platform` holds exactly the migrations this build embeds, by version and
    /// checksum. For a service that must not start on another schema than its own. Reads only:
    /// it runs no migration and takes no lock. A database where `platform` does not exist yet is
    /// [`StoreError::PlatformBehind`].
    ///
    /// [`StoreError::PlatformAhead`] when `platform` has a migration this build lacks;
    /// [`StoreError::PlatformMigration`] when one both have was edited after it was applied,
    /// as `migrate` would say.
    pub async fn check_platform(&self) -> Result<(), StoreError> {
        const ACTION: &str = "check the platform schema";
        let expected = self
            .migrations
            .platform
            .iter()
            .map(|m| m.version)
            .max()
            .unwrap_or(0);
        // The catalog is readable by every role, unlike the table: this tells "not migrated yet"
        // from a failure before the platform role has been asked for.
        let has_table: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
             WHERE n.nspname = 'platform' AND c.relname = '_sqlx_migrations')",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(StoreError::query(ACTION))?;
        if !has_table {
            return Err(StoreError::PlatformBehind { found: 0, expected });
        }
        let mut tx = self.platform_tx(ACTION).await?;
        let applied: Vec<(i64, Vec<u8>)> = sqlx::query_as(
            "SELECT version, checksum FROM _sqlx_migrations WHERE success ORDER BY version",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let found = applied.last().map_or(0, |(version, _)| *version);
        let embedded = &self.migrations.platform;
        if applied
            .iter()
            .any(|(version, _)| !embedded.iter().any(|m| m.version == *version))
        {
            return Err(StoreError::PlatformAhead { found, expected });
        }
        for (version, checksum) in &applied {
            if embedded
                .iter()
                .any(|m| m.version == *version && *m.checksum != **checksum)
            {
                return Err(StoreError::PlatformMigration(
                    sqlx::migrate::MigrateError::VersionMismatch(*version),
                ));
            }
        }
        if embedded
            .iter()
            .any(|m| !applied.iter().any(|(version, _)| *version == m.version))
        {
            return Err(StoreError::PlatformBehind { found, expected });
        }
        Ok(())
    }

    async fn migrate_platform(&self) -> Result<(), StoreError> {
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(StoreError::query("start the platform migration"))?;
        for statement in SETUP {
            sqlx::query(statement)
                .execute(&mut *tx)
                .await
                .map_err(StoreError::query("set up the platform schema"))?;
        }
        scope_to_platform(&mut tx).await?;
        self.migrations
            .platform
            // `run` takes `impl Acquire`, whose higher-ranked bound makes the future non-`Send`.
            .run_direct(None, &mut *tx, false)
            .await
            .map_err(StoreError::PlatformMigration)?;
        tx.commit()
            .await
            .map_err(StoreError::query("commit the platform migration"))
    }

    /// One tenant's migrations, all in one transaction. The caller holds the lock.
    async fn migrate_tenant(&self, tenant: &TenantId) -> Result<(), StoreError> {
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(StoreError::query("start a tenant migration"))?;
        self.migrate_in(&mut tx, tenant).await?;
        tx.commit()
            .await
            .map_err(StoreError::query("commit a tenant migration"))
    }

    /// Runs the tenant migrations inside `tx`, as the tenant, in its schema. Each migration is a
    /// savepoint of `tx`, so one that fails undoes the ones before it when `tx` is dropped.
    pub(crate) async fn migrate_in(
        &self,
        tx: &mut sqlx::PgConnection,
        tenant: &TenantId,
    ) -> Result<(), StoreError> {
        scope_to_tenant(tx, tenant).await?;
        self.migrations
            .tenant
            .run_direct(None, &mut *tx, false)
            .await
            .map_err(|source| StoreError::TenantMigration {
                tenant: tenant.clone(),
                source,
            })
    }

    /// Opens a transaction that holds the migration lock until it ends. The lock is
    /// transaction-scoped, so it is released by a commit, a rollback, or the connection dying,
    /// and never stays on a connection that goes back to the pool.
    pub(crate) async fn lock_migrations(
        &self,
    ) -> Result<Transaction<'static, Postgres>, StoreError> {
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(StoreError::query("take the migration lock"))?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(MIGRATION_LOCK)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query("take the migration lock"))?;
        Ok(tx)
    }

    /// A transaction that acts as `jian_platform`, with `platform` as its schema.
    pub(crate) async fn platform_tx(
        &self,
        action: &'static str,
    ) -> Result<Transaction<'static, Postgres>, StoreError> {
        self.open_tx(&format!("BEGIN; {PLATFORM_SCOPE}"), action)
            .await
    }

    /// A transaction opened by `begin`: `BEGIN` and the settings it is scoped by, as one message,
    /// so that being scoped costs no round trip of its own. Postgres stops at the first statement
    /// that fails and leaves the transaction aborted, which is an error here: a transaction that
    /// was handed out has every one of the settings.
    ///
    /// A connection the server closed while it sat in the pool is found out by this message, as
    /// nothing asks after it before (see [`Database::open`]). Nothing has run by then, so the next
    /// connection is tried, as many times as the pool can have closed ones.
    pub(crate) async fn open_tx(
        &self,
        begin: &str,
        action: &'static str,
    ) -> Result<Transaction<'static, Postgres>, StoreError> {
        let mut left = MAX_CONNECTIONS;
        loop {
            match self.pool.begin_with(AssertSqlSafe(begin.to_owned())).await {
                Err(error) if left > 0 && is_closed(&error) => left -= 1,
                opened => return opened.map_err(StoreError::query(action)),
            }
        }
    }
}

/// Whether the error is the server having closed the connection, and nothing the statement did.
fn is_closed(error: &sqlx::Error) -> bool {
    match error {
        sqlx::Error::Io(_) => true,
        // admin_shutdown and crash_shutdown: the last words of a backend that was ended.
        sqlx::Error::Database(error) => {
            matches!(error.code().as_deref(), Some("57P01" | "57P02"))
        }
        _ => false,
    }
}

/// The statements that make a transaction the platform's.
const PLATFORM_SCOPE: &str = "SET LOCAL ROLE jian_platform; SET LOCAL search_path TO platform";

pub(crate) async fn scope_to_platform(tx: &mut sqlx::PgConnection) -> Result<(), StoreError> {
    sqlx::raw_sql(PLATFORM_SCOPE)
        .execute(&mut *tx)
        .await
        .map(drop)
        .map_err(StoreError::query("act as the platform role"))
}

/// The two statements that make a transaction a tenant's: its role, and its schema as the only
/// one on the search path. `LOCAL`, so both end with the transaction and a pooled connection
/// never carries one tenant's role into the next transaction.
///
/// The text is a validated id behind a fixed prefix, quoted: no caller text reaches the SQL.
pub(crate) fn tenant_scope(tenant: &TenantId) -> String {
    let name = tenant.quoted();
    format!("SET LOCAL ROLE {name}; SET LOCAL search_path TO {name}")
}

/// Puts [`tenant_scope`] on a transaction that is open already.
pub(crate) async fn scope_to_tenant(
    tx: &mut sqlx::PgConnection,
    tenant: &TenantId,
) -> Result<(), StoreError> {
    sqlx::raw_sql(AssertSqlSafe(tenant_scope(tenant)))
        .execute(&mut *tx)
        .await
        .map(drop)
        .map_err(StoreError::query("act as the tenant's role"))
}
