//! The plugin marketplaces the owner added: a GitHub repository (and a ref) that holds a Claude
//! Code or Codex marketplace file, with what the Jian Cloud last said it lists.
//!
//! The store never reads GitHub or the Cloud. The gateway asks the Cloud and records the answer
//! here ([`Database::record_marketplace_read`]); a marketplace with no snapshot yet (the two every
//! home starts with) is read on its first listing. What a snapshot holds is the Cloud's
//! normalized marketplace, kept as JSON: its shape belongs to `jian-plugin-formats`.
//!
//! Removing a marketplace keeps the plugins installed from it: they go on working, and can no
//! longer be updated (their link to it becomes empty).

use serde_json::Value;
use sqlx::AssertSqlSafe;

use crate::machines::iso;
use crate::tokens::{random_id, subject_id};
use crate::{Database, StoreError, TenantCtx};

subject_id! {
    /// A marketplace a tenant added.
    MarketplaceId,
}

/// The most marketplaces a home holds: each is read from the Cloud on its own.
pub const MAX_MARKETPLACES: usize = 50;

/// One marketplace as stored.
#[derive(Clone, Debug, PartialEq)]
pub struct StoredMarketplace {
    /// Its id.
    pub id: MarketplaceId,
    /// `owner/repo` on GitHub.
    pub repo: String,
    /// The branch or tag the owner gave; `None` is the default branch.
    pub reference: Option<String>,
    /// The marketplace's own name, once read.
    pub name: Option<String>,
    /// What it calls itself for people, once read and when it says.
    pub display_name: Option<String>,
    /// The commit of the last read that worked.
    pub last_commit: Option<String>,
    /// The marketplace the last read that worked answered, as the Cloud sent it.
    pub snapshot: Option<Value>,
    /// Why the last read failed, `None` after one that worked.
    pub last_error: Option<String>,
    /// When it was last read, UTC ISO 8601.
    pub fetched_at: Option<String>,
    /// When it was added, UTC ISO 8601.
    pub created_at: String,
}

/// What a read of a marketplace gave.
#[derive(Clone, Debug)]
pub enum MarketplaceRead {
    /// The Cloud answered.
    Read {
        /// The marketplace's name.
        name: String,
        /// Its name for people, when it has one.
        display_name: Option<String>,
        /// The commit the ref pointed to.
        commit: String,
        /// The marketplace as the Cloud sent it.
        snapshot: Value,
    },
    /// It did not; the earlier snapshot is kept. Words for a person, never a secret.
    Failed(String),
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    repo: String,
    reference: Option<String>,
    name: Option<String>,
    display_name: Option<String>,
    last_commit: Option<String>,
    snapshot: Option<Value>,
    last_error: Option<String>,
    fetched_at: Option<String>,
    created_at: String,
}

impl From<Row> for StoredMarketplace {
    fn from(row: Row) -> Self {
        Self {
            id: MarketplaceId::new(row.id),
            repo: row.repo,
            reference: row.reference,
            name: row.name,
            display_name: row.display_name,
            last_commit: row.last_commit,
            snapshot: row.snapshot,
            last_error: row.last_error,
            fetched_at: row.fetched_at,
            created_at: row.created_at,
        }
    }
}

const COLUMNS: &str = concat!(
    "m.id, m.repo, m.reference, m.name, m.display_name, m.last_commit, m.snapshot, m.last_error, ",
    iso!("m.fetched_at"),
    " AS fetched_at, ",
    iso!("m.created_at"),
    " AS created_at"
);

/// `owner/repo`: what GitHub allows in each half, and no more than the table keeps.
fn valid_repo(repo: &str) -> bool {
    let Some((owner, name)) = repo.split_once('/') else {
        return false;
    };
    [owner, name].iter().all(|part| {
        (1..=100).contains(&part.len())
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
    })
}

impl Database {
    /// The home's marketplaces, in the order they were added.
    pub async fn plugin_marketplaces(
        &self,
        ctx: &TenantCtx,
    ) -> Result<Vec<StoredMarketplace>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM plugin_marketplaces m ORDER BY m.seq"
        )))
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list the plugin marketplaces"))?;
        Ok(rows.into_iter().map(Into::into).collect())
    }

    /// One marketplace of the home.
    pub async fn plugin_marketplace(
        &self,
        ctx: &TenantCtx,
        id: &MarketplaceId,
    ) -> Result<Option<StoredMarketplace>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM plugin_marketplaces m WHERE m.id = $1"
        )))
        .bind(id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a plugin marketplace"))?;
        Ok(row.map(Into::into))
    }

    /// Adds a marketplace, not yet read.
    ///
    /// # Errors
    ///
    /// [`StoreError::InvalidWorkspace`] for a repository that is not `owner/repo` or a ref out of
    /// bounds, [`StoreError::Conflict`] when the home has it already (same repository and ref) or
    /// holds [`MAX_MARKETPLACES`].
    pub async fn add_plugin_marketplace(
        &self,
        ctx: &TenantCtx,
        repo: &str,
        reference: Option<&str>,
    ) -> Result<StoredMarketplace, StoreError> {
        const ACTION: &str = "add a plugin marketplace";
        if !valid_repo(repo) {
            return Err(StoreError::InvalidWorkspace(
                "a marketplace is a GitHub repository, owner/repo",
            ));
        }
        let reference = reference.map(str::trim).filter(|r| !r.is_empty());
        if reference.is_some_and(|r| r.len() > 255 || r.chars().any(char::is_whitespace)) {
            return Err(StoreError::InvalidWorkspace(
                "a ref is up to 255 characters with no space",
            ));
        }
        let id = MarketplaceId::new(random_id("pmk_")?);
        let mut tx = self.begin(ctx).await?;
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM plugin_marketplaces")
            .fetch_one(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        if usize::try_from(count).unwrap_or(usize::MAX) >= MAX_MARKETPLACES {
            return Err(StoreError::Conflict(
                "this home has as many marketplaces as it may",
            ));
        }
        let added = sqlx::query(
            "INSERT INTO plugin_marketplaces (id, repo, reference) VALUES ($1, $2, $3) \
             ON CONFLICT DO NOTHING",
        )
        .bind(id.as_str())
        .bind(repo)
        .bind(reference)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        if added == 0 {
            return Err(StoreError::Conflict("this marketplace is added already"));
        }
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.plugin_marketplace(ctx, &id)
            .await?
            .ok_or(StoreError::Vanished)
    }

    /// Keeps what a read of the marketplace gave: the new snapshot, or why it failed with the
    /// old snapshot kept. `None` when there is no such marketplace (it was removed meanwhile).
    pub async fn record_marketplace_read(
        &self,
        ctx: &TenantCtx,
        id: &MarketplaceId,
        read: &MarketplaceRead,
    ) -> Result<Option<StoredMarketplace>, StoreError> {
        const ACTION: &str = "keep a marketplace's read";
        let mut tx = self.begin(ctx).await?;
        let done = match read {
            MarketplaceRead::Read {
                name,
                display_name,
                commit,
                snapshot,
            } => sqlx::query(
                "UPDATE plugin_marketplaces SET name = $2, display_name = $3, last_commit = $4, \
                 snapshot = $5, last_error = NULL, fetched_at = now() WHERE id = $1",
            )
            .bind(id.as_str())
            .bind(name.chars().take(200).collect::<String>())
            .bind(
                display_name
                    .as_ref()
                    .map(|d| d.chars().take(200).collect::<String>()),
            )
            .bind(commit)
            .bind(snapshot)
            .execute(&mut *tx)
            .await,
            MarketplaceRead::Failed(why) => sqlx::query(
                "UPDATE plugin_marketplaces SET last_error = $2, fetched_at = now() WHERE id = $1",
            )
            .bind(id.as_str())
            .bind(why.chars().take(1000).collect::<String>())
            .execute(&mut *tx)
            .await,
        }
        .map_err(StoreError::query(ACTION))?
        .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        if done == 0 {
            return Ok(None);
        }
        self.plugin_marketplace(ctx, id).await
    }

    /// Removes a marketplace. Plugins installed from it stay installed and working, with no
    /// marketplace to update from. `false` when there is no such marketplace.
    pub async fn remove_plugin_marketplace(
        &self,
        ctx: &TenantCtx,
        id: &MarketplaceId,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "remove a plugin marketplace";
        let mut tx = self.begin(ctx).await?;
        let removed = sqlx::query("DELETE FROM plugin_marketplaces WHERE id = $1")
            .bind(id.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?
            .rows_affected();
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(removed == 1)
    }
}
