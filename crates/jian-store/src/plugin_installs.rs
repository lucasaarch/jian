//! Plugins installed from a marketplace: the bundle as installed, its skills (apart from the
//! library), its MCP servers as `mcp` connector accounts linked to it, and which agents have its
//! skills switched off.
//!
//! The store keeps what the gateway gives: the bundle is JSON whose shape belongs to
//! `jian-plugin-formats`, a server's settings are the `mcp` plugin's. What it holds are the rules
//! that need the rows: one plugin of a name in the home, an install and its accounts and their
//! secrets written or removed together (one transaction, secrets included), an update that
//! changes accounts in place by server name so the agents' choices stay, and "on unless switched
//! off" for a plugin's skills per agent.
//!
//! A plugin skill is offered to an agent as `<plugin>:<skill>`; the library's `skills_off` does
//! not reach it (that switch is for library skills).

mod choices;
mod writing;

use std::collections::BTreeMap;

use serde_json::Value;
use sqlx::{AssertSqlSafe, PgConnection};

pub use choices::{AgentPluginSkill, PluginSkillEntry};

use crate::connectors::ConnectorAccountId;
use crate::machines::iso;
use crate::plugin_marketplaces::MarketplaceId;
use crate::secrets::Secret;
use crate::tokens::subject_id;
use crate::{Database, StoreError, TenantCtx};

subject_id! {
    /// A plugin installed in a tenant.
    PluginInstallId,
}

/// One skill of a plugin.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginSkill {
    /// Its name in the plugin: `[a-z0-9][a-z0-9_-]{0,63}`.
    pub name: String,
    /// When to use it: what the agent's index shows.
    pub description: String,
    /// The body of its `SKILL.md`.
    pub instructions: String,
    /// The skill folder's other text files, by path inside the folder.
    pub files: BTreeMap<String, String>,
}

/// One MCP server of a plugin, as the `mcp` account it becomes.
#[derive(Debug)]
pub struct PluginServerAccount {
    /// The server's name in the plugin: what an update matches accounts by.
    pub server: String,
    /// The account's name.
    pub account_name: String,
    /// The account's settings (the `mcp` plugin's), no secret in them.
    pub config: Value,
    /// The account's one vault secret; `None` removes the one there is.
    pub secret: Option<Secret>,
    /// The values the owner filled in for the server's fields, kept in the vault under
    /// [`plugin_fields_owner`] so an update can keep them; `None` removes them.
    pub fields: Option<Secret>,
}

/// Where the values filled in for a plugin server's fields are kept in the vault: apart from the
/// account's own secret, which the `mcp` plugin rewrites when it renews a token.
pub fn plugin_fields_owner(id: &ConnectorAccountId) -> String {
    format!("connector-fields:{id}")
}

/// What an install or an update writes.
#[derive(Debug)]
pub struct NewPluginInstall {
    /// The plugin's name, unique in the home.
    pub name: String,
    /// The marketplace it comes from.
    pub marketplace: Option<MarketplaceId>,
    /// That marketplace's name, kept for `name@marketplace` when the marketplace is removed.
    pub marketplace_name: String,
    /// Its repository, `owner/repo`.
    pub marketplace_repo: String,
    /// The ref the marketplace was read at; `None` is the default branch.
    pub marketplace_ref: Option<String>,
    /// The marketplace's commit the plugin was resolved at.
    pub marketplace_commit: String,
    /// The repository that holds the plugin's files.
    pub source_repo: String,
    /// Its commit: what the install is pinned to.
    pub source_commit: String,
    /// The bundle's hash, lowercase hex SHA-256.
    pub bundle_hash: String,
    /// The bundle as installed.
    pub bundle: Value,
    /// The complete pinned package, stored separately so catalog reads need not load its bytes.
    pub machine_package: Option<Value>,
    /// Its skills.
    pub skills: Vec<PluginSkill>,
    /// Its servers.
    pub servers: Vec<PluginServerAccount>,
}

/// An installed server: the plugin's name for it and its account.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstalledServer {
    /// The server's name in the plugin.
    pub server: String,
    /// The `mcp` account that runs it.
    pub account: ConnectorAccountId,
}

/// One installed plugin.
#[derive(Clone, Debug, PartialEq)]
pub struct PluginInstall {
    /// Its id.
    pub id: PluginInstallId,
    /// Its name.
    pub name: String,
    /// The marketplace it came from; `None` once that was removed.
    pub marketplace: Option<MarketplaceId>,
    /// That marketplace's name.
    pub marketplace_name: String,
    /// Its repository.
    pub marketplace_repo: String,
    /// The ref it was read at.
    pub marketplace_ref: Option<String>,
    /// The marketplace's commit at install or last update.
    pub marketplace_commit: String,
    /// The repository of the plugin's files.
    pub source_repo: String,
    /// The commit the install is pinned to.
    pub source_commit: String,
    /// The installed bundle's hash.
    pub bundle_hash: String,
    /// The bundle as installed.
    pub bundle: Value,
    /// The marketplace's commit at its last refresh, when one saw this plugin.
    pub latest_commit: Option<String>,
    /// The hash of the bundle the marketplace pointed to at that refresh.
    pub latest_hash: Option<String>,
    /// When it was installed, UTC ISO 8601.
    pub installed_at: String,
    /// When it was last updated, UTC ISO 8601.
    pub updated_at: String,
    /// Its servers' accounts.
    pub servers: Vec<InstalledServer>,
}

impl PluginInstall {
    /// Whether the marketplace now points to a different bundle than the one installed.
    #[must_use]
    pub fn update_available(&self) -> bool {
        self.latest_hash
            .as_ref()
            .is_some_and(|latest| *latest != self.bundle_hash)
    }
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    name: String,
    marketplace_id: Option<String>,
    marketplace_name: String,
    marketplace_repo: String,
    marketplace_ref: Option<String>,
    marketplace_commit: String,
    source_repo: String,
    source_commit: String,
    bundle_hash: String,
    bundle: Value,
    latest_commit: Option<String>,
    latest_hash: Option<String>,
    installed_at: String,
    updated_at: String,
}

const COLUMNS: &str = concat!(
    "p.id, p.name, p.marketplace_id, p.marketplace_name, p.marketplace_repo, p.marketplace_ref, \
     p.marketplace_commit, p.source_repo, p.source_commit, p.bundle_hash, p.bundle, \
     p.latest_commit, p.latest_hash, ",
    iso!("p.installed_at"),
    " AS installed_at, ",
    iso!("p.updated_at"),
    " AS updated_at"
);

async fn servers_of(
    tx: &mut PgConnection,
    install: &str,
) -> Result<Vec<InstalledServer>, StoreError> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT plugin_server, id FROM connector_accounts WHERE plugin_install_id = $1 \
         ORDER BY plugin_server",
    )
    .bind(install)
    .fetch_all(tx)
    .await
    .map_err(StoreError::query("read a plugin's servers"))?;
    Ok(rows
        .into_iter()
        .map(|(server, id)| InstalledServer {
            server,
            account: ConnectorAccountId::new(id),
        })
        .collect())
}

async fn filled(tx: &mut PgConnection, rows: Vec<Row>) -> Result<Vec<PluginInstall>, StoreError> {
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let servers = servers_of(&mut *tx, &row.id).await?;
        out.push(PluginInstall {
            id: PluginInstallId::new(row.id),
            name: row.name,
            marketplace: row.marketplace_id.map(MarketplaceId::new),
            marketplace_name: row.marketplace_name,
            marketplace_repo: row.marketplace_repo,
            marketplace_ref: row.marketplace_ref,
            marketplace_commit: row.marketplace_commit,
            source_repo: row.source_repo,
            source_commit: row.source_commit,
            bundle_hash: row.bundle_hash,
            bundle: row.bundle,
            latest_commit: row.latest_commit,
            latest_hash: row.latest_hash,
            installed_at: row.installed_at,
            updated_at: row.updated_at,
            servers,
        });
    }
    Ok(out)
}

/// Lowercase hex of `len` characters.
fn hex(text: &str, len: usize) -> bool {
    text.len() == len
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// A plugin's name: what the table allows, so a bad one is a refusal and not a failed query.
fn valid_plugin_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_alphanumeric())
        && name.len() <= 100
        && bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

/// A plugin skill's name.
fn valid_plugin_skill_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes
        .next()
        .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && name.len() <= 64
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
}

impl Database {
    /// Attach the files to a legacy installation only while its pinned commits still match.
    pub async fn attach_installed_plugin_package(
        &self,
        ctx: &TenantCtx,
        install: &PluginInstall,
        package: &Value,
    ) -> Result<bool, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let attached = sqlx::query(
            "UPDATE plugin_installs SET machine_package = $4 \
             WHERE id = $1 AND source_commit = $2 AND marketplace_commit = $3 \
               AND machine_package IS NULL",
        )
        .bind(install.id.as_str())
        .bind(&install.source_commit)
        .bind(&install.marketplace_commit)
        .bind(package)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query("attach a plugin package"))?;
        tx.commit()
            .await
            .map_err(StoreError::query("keep a plugin package"))?;
        Ok(attached.rows_affected() != 0)
    }

    /// Connector accounts belonging to marketplace installations the machine did not prepare.
    pub async fn unready_plugin_accounts(
        &self,
        ctx: &TenantCtx,
        ready: &[PluginInstallId],
    ) -> Result<Vec<ConnectorAccountId>, StoreError> {
        let ids: Vec<&str> = ready.iter().map(PluginInstallId::as_str).collect();
        let mut tx = self.begin(ctx).await?;
        let accounts: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM connector_accounts WHERE plugin_install_id IS NOT NULL \
             AND NOT (plugin_install_id = ANY($1))",
        )
        .bind(ids)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read unready plugin accounts"))?;
        Ok(accounts.into_iter().map(ConnectorAccountId::new).collect())
    }

    /// The pins to prepare on a machine, without reading the packages themselves.
    pub async fn installed_plugin_package_pins(
        &self,
        ctx: &TenantCtx,
    ) -> Result<Vec<(PluginInstallId, String, String)>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT id, source_commit, machine_package->>'hash' FROM plugin_installs \
             WHERE machine_package->>'hash' IS NOT NULL ORDER BY seq",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list plugin package pins"))?;
        Ok(rows
            .into_iter()
            .map(|(id, commit, hash)| (PluginInstallId::new(id), commit, hash))
            .collect())
    }

    /// Reads the complete package only if the installation is still at the requested source commit.
    pub async fn installed_plugin_package(
        &self,
        ctx: &TenantCtx,
        id: &PluginInstallId,
        commit: &str,
    ) -> Result<Option<Value>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        sqlx::query_scalar(
            "SELECT machine_package FROM plugin_installs \
             WHERE id = $1 AND source_commit = $2 AND machine_package IS NOT NULL",
        )
        .bind(id.as_str())
        .bind(commit)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read an installed plugin package"))
    }

    /// The plugins installed in the home, in the order they were installed.
    pub async fn plugin_installs(&self, ctx: &TenantCtx) -> Result<Vec<PluginInstall>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM plugin_installs p ORDER BY p.seq"
        )))
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list the installed plugins"))?;
        filled(&mut tx, rows).await
    }

    /// One installed plugin of the home.
    pub async fn plugin_install(
        &self,
        ctx: &TenantCtx,
        id: &PluginInstallId,
    ) -> Result<Option<PluginInstall>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM plugin_installs p WHERE p.id = $1"
        )))
        .bind(id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read an installed plugin"))?;
        Ok(filled(&mut tx, row.into_iter().collect()).await?.pop())
    }

    /// The skills of an installed plugin, by name. Empty for a plugin that is not the home's.
    pub async fn plugin_skills(
        &self,
        ctx: &TenantCtx,
        id: &PluginInstallId,
    ) -> Result<Vec<PluginSkill>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<(String, String, String, Value)> = sqlx::query_as(
            "SELECT name, description, instructions, files FROM plugin_skills \
             WHERE install_id = $1 ORDER BY name",
        )
        .bind(id.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read a plugin's skills"))?;
        Ok(rows
            .into_iter()
            .map(|(name, description, instructions, files)| PluginSkill {
                name,
                description,
                instructions,
                files: serde_json::from_value(files).unwrap_or_default(),
            })
            .collect())
    }

    /// Keeps what the marketplace pointed to for this plugin at its last refresh: the commit and
    /// the bundle's hash, which say whether an update is there. `false` when there is no such
    /// install.
    pub async fn set_plugin_latest(
        &self,
        ctx: &TenantCtx,
        id: &PluginInstallId,
        commit: &str,
        hash: &str,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "keep a plugin's latest version";
        if !hex(commit, 40) || !hex(hash, 64) {
            return Err(StoreError::InvalidWorkspace(
                "a commit is 40 and a hash 64 lowercase hex digits",
            ));
        }
        let mut tx = self.begin(ctx).await?;
        let done = sqlx::query(
            "UPDATE plugin_installs SET latest_commit = $2, latest_hash = $3 WHERE id = $1",
        )
        .bind(id.as_str())
        .bind(commit)
        .bind(hash)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(done == 1)
    }
}
