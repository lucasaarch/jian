//! The complete, inert contents of a plugin at a pinned source commit.

use std::collections::{BTreeMap, BTreeSet};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{FormatError, Limits};

/// A regular file in a plugin package. Links and submodules are not regular files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageFile {
    /// The file's bytes in standard base64, including for non-text assets.
    pub content: String,
    /// Whether the source tree marks the file executable.
    pub executable: bool,
}

/// The files a worker can materialize for one version of an installed plugin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginPackage {
    /// Paths relative to the plugin root, in a stable order.
    pub files: BTreeMap<String, PackageFile>,
}

/// Whether a path can name a file on the supported systems. Refuse Windows devices and names
/// Windows would reinterpret even when the package is currently being read on Unix.
pub fn portable_package_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && path.split('/').all(|part| {
            if part.is_empty()
                || part.len() > 255
                || part.ends_with(['.', ' '])
                || part
                    .chars()
                    .any(|c| c.is_control() || r#"\:<>|?*""#.contains(c))
                || part.eq_ignore_ascii_case(".git")
            {
                return false;
            }
            let stem = part.split('.').next().unwrap_or_default().to_uppercase();
            !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                && !["COM", "LPT"].iter().any(|prefix| {
                    stem.strip_prefix(prefix).is_some_and(|suffix| {
                        matches!(
                            suffix,
                            "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                        )
                    })
                })
        })
}

impl PluginPackage {
    /// Validate the whole package before writing anything. Return an identifier that changes
    /// with any path, byte or executable bit, even when the preview would be identical.
    pub fn validate_and_hash(&self, limits: &Limits) -> Result<String, FormatError> {
        let check_size = |size, limit, what: &str| {
            if size > limit {
                Err(FormatError::TooLarge {
                    what: what.to_owned(),
                    limit,
                })
            } else {
                Ok(())
            }
        };
        check_size(self.files.len(), limits.files, "the plugin package's files")?;
        let mut files = BTreeSet::new();
        let mut dirs = BTreeMap::new();
        let mut total = 0usize;
        let mut hash = Sha256::new();

        for (path, file) in &self.files {
            let invalid = || FormatError::PackageFile { path: path.clone() };
            let folded = path.to_lowercase();
            if !portable_package_path(path) || dirs.contains_key(&folded) || !files.insert(folded) {
                return Err(invalid());
            }
            for (at, _) in path.match_indices('/') {
                let dir = &path[..at];
                let folded = dir.to_lowercase();
                if files.contains(&folded)
                    || dirs.insert(folded, dir).is_some_and(|other| other != dir)
                {
                    return Err(invalid());
                }
            }
            check_size(
                file.content.len(),
                limits.file_bytes.div_ceil(3).saturating_mul(4),
                path,
            )?;
            let bytes = STANDARD.decode(&file.content).map_err(|_| invalid())?;
            check_size(bytes.len(), limits.file_bytes, path)?;
            total = total.saturating_add(bytes.len());
            check_size(total, limits.bundle_bytes, "the plugin package")?;
            hash.update((path.len() as u64).to_be_bytes());
            hash.update(path.as_bytes());
            hash.update([u8::from(file.executable)]);
            hash.update((bytes.len() as u64).to_be_bytes());
            hash.update(bytes);
        }
        Ok(format!("{:x}", hash.finalize()))
    }
}
