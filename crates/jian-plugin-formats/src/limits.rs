//! The bounds of a bundle and a marketplace, and the check both ends of the wire run: the Cloud
//! before it serves a bundle, the gateway again when it receives one.

use crate::FormatError;
use crate::bundle::{Bundle, MAX_EXAMPLE_CHARS, MAX_EXAMPLES};
use crate::marketplace::Marketplace;
use crate::paths::inside;
use crate::servers::is_https;

/// How big a plugin or a marketplace may be. Over a bound is an error, never a cut bundle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// The most bytes of one skill file.
    pub file_bytes: usize,
    /// The most bytes of all of a bundle's skill files together.
    pub bundle_bytes: usize,
    /// The most skill files in a bundle.
    pub files: usize,
    /// The most plugins a marketplace lists.
    pub entries: usize,
}

impl Limits {
    /// The bounds the Cloud and the gateway use: 1 MiB a file, as the skill import has, 8 MiB a
    /// bundle, 5,000 files and 500 plugins a marketplace. The file cap matches the Cloud's path
    /// cap, so large plugins stay viewable while byte limits still bound the payload.
    pub const DEFAULT: Limits = Limits {
        file_bytes: 1 << 20,
        bundle_bytes: 8 << 20,
        files: 5_000,
        entries: 500,
    };
}

/// The longest skill or plugin name, as Claude Code allows them.
const NAME_CHARS: usize = 64;

/// Whether `name` is `[a-z0-9][a-z0-9-]*`, at most 64 long: a skill is named `<plugin>:<skill>` in
/// a run, so neither may carry anything else.
fn is_name(name: &str) -> bool {
    name.len() <= NAME_CHARS
        && name.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Checks `bundle` against `limits` and its own content: sizes and counts, names, file paths that
/// stay in their skill, https servers, and a `hash` that matches.
pub fn validate(bundle: &Bundle, limits: &Limits) -> Result<(), FormatError> {
    let too_large = |what: String, limit| FormatError::TooLarge { what, limit };
    if bundle.display.examples.len() > MAX_EXAMPLES {
        return Err(too_large("the plugin's examples".into(), MAX_EXAMPLES));
    }
    if bundle
        .display
        .examples
        .iter()
        .any(|prompt| prompt.chars().count() > MAX_EXAMPLE_CHARS)
    {
        return Err(too_large("a plugin example".into(), MAX_EXAMPLE_CHARS));
    }
    let files = bundle.skills.iter().flat_map(|skill| {
        skill
            .files
            .iter()
            .map(move |(path, text)| (skill, path, text))
    });
    if files.clone().count() > limits.files {
        return Err(too_large("the plugin's files".into(), limits.files));
    }
    let mut total = 0usize;
    for (skill, path, text) in files {
        if text.len() > limits.file_bytes {
            return Err(too_large(
                format!("{path} of skill {}", skill.name),
                limits.file_bytes,
            ));
        }
        if inside(path).as_deref() != Some(path.as_str()) || path.is_empty() {
            return Err(FormatError::BadName { name: path.clone() });
        }
        total += text.len();
    }
    if total > limits.bundle_bytes {
        return Err(too_large("the plugin".into(), limits.bundle_bytes));
    }
    for name in std::iter::once(&bundle.name).chain(bundle.skills.iter().map(|skill| &skill.name)) {
        if !is_name(name) {
            return Err(FormatError::BadName { name: name.clone() });
        }
    }
    if let Some(server) = bundle.servers.iter().find(|server| !is_https(&server.url)) {
        return Err(FormatError::NotHttps {
            server: server.name.clone(),
        });
    }
    if bundle.hash != bundle.compute_hash() {
        return Err(FormatError::HashMismatch);
    }
    Ok(())
}

/// Checks that `marketplace` lists no more plugins than `limits` allows.
pub fn check_marketplace(marketplace: &Marketplace, limits: &Limits) -> Result<(), FormatError> {
    if marketplace.entries.len() > limits.entries {
        return Err(FormatError::TooLarge {
            what: format!("marketplace {}", marketplace.name),
            limit: limits.entries,
        });
    }
    Ok(())
}
