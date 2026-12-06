//! What crosses between the Cloud and the gateway: the JSON bodies the Cloud returns, and the
//! repositories an owner may add as a marketplace.

use serde::{Deserialize, Serialize};

use crate::FormatError;
use crate::bundle::Bundle;
use crate::github::{is_reference, is_repo, url_repo};
use crate::marketplace::Marketplace;

/// A marketplace as the Cloud read it at one commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceSnapshot {
    /// The repository, `owner/repo`.
    pub repo: String,
    /// The ref the owner gave; `None` is the default branch.
    pub reference: Option<String>,
    /// The 40-hex commit the ref resolved to, which the snapshot was read at.
    pub commit: String,
    /// What the marketplace lists.
    pub marketplace: Marketplace,
}

/// A plugin of a marketplace, as the Cloud read it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSnapshot {
    /// The marketplace's repository, `owner/repo`.
    pub marketplace_repo: String,
    /// The marketplace's commit the entry was read at.
    pub marketplace_commit: String,
    /// The entry's name in the marketplace.
    pub entry: String,
    /// The repository that holds the plugin's files: the marketplace's for a relative source,
    /// the plugin's own for a GitHub one.
    pub source_repo: String,
    /// The commit of [`PluginSnapshot::source_repo`] the files were read at; an install is pinned
    /// to it.
    pub source_commit: String,
    /// The plugin, normalized.
    pub bundle: Bundle,
}

/// The body of a Cloud answer that is not a success.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudError {
    /// What kind of failure it is, for the gateway to act on.
    pub code: CloudErrorCode,
    /// What went wrong, for the owner.
    pub message: String,
}

/// The kinds of Cloud failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CloudErrorCode {
    /// The relay key is missing, unknown or revoked.
    Unauthorized,
    /// The key asked too often; try later.
    RateLimited,
    /// No such repository, ref, marketplace file or plugin.
    NotFound,
    /// What GitHub holds is not a marketplace or plugin Jian can read, or is over a limit.
    Invalid,
    /// GitHub failed or refused the Cloud.
    Upstream,
}

/// The repository and ref an owner typed to add a marketplace: `owner/repo`, `owner/repo@ref`, or
/// `https://github.com/owner/repo` with an optional `.git` or `/tree/<ref>`. Anything else (another
/// host, an SSH URL, a path inside the repository) is refused, since only GitHub is read.
pub fn parse_repo(input: &str) -> Result<(String, Option<String>), FormatError> {
    let refused = || FormatError::BadRepo {
        input: input.to_owned(),
    };
    let text = input.trim();
    if text.starts_with("https://") {
        return url_repo(text).ok_or_else(refused);
    }
    let (repo, reference) = match text.split_once('@') {
        Some((repo, reference)) if is_reference(reference) => (repo, Some(reference.to_owned())),
        Some(_) => return Err(refused()),
        None => (text, None),
    };
    if !is_repo(repo) {
        return Err(refused());
    }
    Ok((repo.to_owned(), reference))
}
