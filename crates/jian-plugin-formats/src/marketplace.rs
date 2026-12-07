//! Marketplace files: Claude Code's and Codex's, read into one list of entries.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::FormatError;
use crate::github::{is_reference, is_repo, url_repo};
use crate::paths::inside;

/// Where a repository's marketplace file may be, in lookup order. A repository with both is one
/// marketplace and Claude's wins on a conflict: it is the one Codex also reads as a fallback.
pub const MARKETPLACE_FILES: [&str; 2] = [
    ".claude-plugin/marketplace.json",
    ".agents/plugins/marketplace.json",
];

/// A marketplace: its name and the plugins it lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Marketplace {
    /// The marketplace's `name`.
    pub name: String,
    /// Codex's `interface.displayName`, when there is one.
    pub display_name: Option<String>,
    /// The plugins, in the file's order (Claude's first, then those only Codex lists).
    pub entries: Vec<Entry>,
}

/// One plugin a marketplace lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// The plugin's name in the marketplace.
    pub name: String,
    /// What the marketplace says the plugin does.
    pub description: Option<String>,
    /// The marketplace's category for it.
    pub category: Option<String>,
    /// A public GitHub raw URL for the plugin's listing icon, when provided.
    pub icon: Option<String>,
    /// Where its files are.
    pub source: EntrySource,
}

/// Where a plugin's files are. Only GitHub is reachable; anything else is listed with its reason
/// instead of failing the whole marketplace (Codex skips such entries the same way).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum EntrySource {
    /// A directory of the marketplace's own repository, at the marketplace's commit; `""` is the
    /// repository's root.
    Relative {
        /// The directory, `/`-separated, without a leading `./`, never leaving the repository.
        path: String,
    },
    /// Another GitHub repository.
    Github {
        /// `owner/repo`.
        repo: String,
        /// The plugin's directory in it, when it is not the root.
        path: Option<String>,
        /// The branch or tag to read, when the entry names one.
        reference: Option<String>,
        /// The commit to read, when the entry pins one.
        sha: Option<String>,
    },
    /// A source Jian cannot fetch, or an entry it cannot read.
    Unavailable {
        /// Why, for the owner.
        reason: String,
    },
}

/// The marketplace of a repository from the contents of its two possible files
/// ([`MARKETPLACE_FILES`]), each `None` when the repository does not have it.
pub fn parse_marketplace(
    claude: Option<&str>,
    codex: Option<&str>,
) -> Result<Marketplace, FormatError> {
    let files: Vec<File> = MARKETPLACE_FILES
        .iter()
        .zip([claude, codex])
        .filter_map(|(path, text)| text.map(|text| File::read(path, text)))
        .collect::<Result<_, _>>()?;
    let Some(first) = files.first() else {
        return Err(FormatError::NoMarketplace);
    };
    let name = files
        .iter()
        .find_map(|file| file.json.get("name").and_then(Value::as_str))
        .ok_or_else(|| FormatError::Json {
            file: first.path.to_owned(),
            message: "it has no name".to_owned(),
        })?
        .to_owned();
    let display_name = files.iter().find_map(|file| {
        file.json
            .pointer("/interface/displayName")
            .and_then(Value::as_str)
            .map(str::to_owned)
    });
    let mut entries: Vec<Entry> = Vec::new();
    for file in &files {
        for (index, raw) in file.plugins.iter().enumerate() {
            let entry = entry(index, raw);
            if !entries.iter().any(|known| known.name == entry.name) {
                entries.push(entry);
            }
        }
    }
    Ok(Marketplace {
        name,
        display_name,
        entries,
    })
}

struct File<'a> {
    path: &'a str,
    json: Value,
    plugins: Vec<Value>,
}

impl<'a> File<'a> {
    fn read(path: &'a str, text: &str) -> Result<Self, FormatError> {
        let invalid = |message: String| FormatError::Json {
            file: path.to_owned(),
            message,
        };
        let json: Value = serde_json::from_str(text).map_err(|error| invalid(error.to_string()))?;
        let plugins = json
            .get("plugins")
            .and_then(Value::as_array)
            .cloned()
            .ok_or_else(|| invalid("it has no `plugins` list".to_owned()))?;
        Ok(Self {
            path,
            json,
            plugins,
        })
    }
}

/// One entry, read on its own so that a bad one is listed as unavailable and the rest still are.
fn entry(index: usize, raw: &Value) -> Entry {
    let text = |key: &str| raw.get(key).and_then(Value::as_str).map(str::to_owned);
    let (name, source) = match text("name") {
        // An entry with no name is still shown, so the owner sees the marketplace has a bad one.
        None => (
            format!("#{}", index + 1),
            unavailable("the entry has no name"),
        ),
        Some(name) => (name, source(raw.get("source"))),
    };
    Entry {
        name,
        description: text("description"),
        category: text("category"),
        icon: text("icon"),
        source,
    }
}

fn unavailable(reason: impl Into<String>) -> EntrySource {
    EntrySource::Unavailable {
        reason: reason.into(),
    }
}

fn source(raw: Option<&Value>) -> EntrySource {
    let raw = match raw {
        None => return unavailable("the entry has no source"),
        Some(Value::String(path)) => return relative(path),
        Some(raw) => raw,
    };
    let text = |key: &str| raw.get(key).and_then(Value::as_str);
    let reference = text("ref").map(str::to_owned);
    let sha = text("sha").map(str::to_owned);
    if let Some(bad) = [&reference, &sha]
        .into_iter()
        .flatten()
        .find(|value| !is_reference(value))
    {
        return unavailable(format!("`{bad}` is not a git ref"));
    }
    match text("source") {
        Some("local") => {
            text("path").map_or_else(|| unavailable("the local source has no path"), relative)
        }
        Some("github") => match text("repo") {
            Some(repo) if is_repo(repo) => EntrySource::Github {
                repo: repo.to_owned(),
                path: None,
                reference,
                sha,
            },
            _ => unavailable("the github source has no `owner/repo`"),
        },
        Some(kind @ ("url" | "git-subdir")) => {
            let Some(url) = text("url") else {
                return unavailable(format!("the {kind} source has no url"));
            };
            let Some((repo, url_reference)) = url_repo(url) else {
                return unavailable(format!(
                    "{url} is not on github.com; Jian reads plugins only from GitHub"
                ));
            };
            let path = match text("path").map(inside) {
                None => None,
                Some(None) => return unavailable("the source's path leaves its repository"),
                Some(Some(path)) => Some(path).filter(|path| !path.is_empty()),
            };
            EntrySource::Github {
                repo,
                path,
                reference: reference.or(url_reference),
                sha,
            }
        }
        Some(kind) => unavailable(format!(
            "{kind} sources are not supported; Jian reads plugins only from GitHub"
        )),
        None => unavailable("the source does not say its kind"),
    }
}

fn relative(path: &str) -> EntrySource {
    inside(path).map_or_else(
        || unavailable(format!("{path} leaves the marketplace's repository")),
        |path| EntrySource::Relative { path },
    )
}
