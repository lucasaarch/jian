//! A plugin as Jian takes it: a normalized bundle of what it can use and what it cannot.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::servers::Server;
use crate::tree::FileTree;
use crate::{FormatError, manifest, servers, skills};

pub(crate) const MAX_EXAMPLES: usize = 3;
pub(crate) const MAX_EXAMPLE_CHARS: usize = 128;

/// A plugin, normalized: its skills, its remote MCP servers, and what it carries that Jian does not support. The Cloud
/// sends it to the gateway, which stores it as installed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bundle {
    /// The plugin's name: its manifest's, or else the marketplace entry's.
    pub name: String,
    /// What the plugin's page shows of it.
    pub display: Display,
    /// Its skills, sorted by name.
    pub skills: Vec<Skill>,
    /// Its remote MCP servers, sorted by name.
    pub servers: Vec<Server>,
    /// What it carries that Jian does not support, sorted, each with the reason.
    pub unsupported: Vec<Unsupported>,
    /// Lowercase hex SHA-256 of the bundle's content ([`Bundle::compute_hash`]). An update is
    /// shown when the marketplace's bundle has another hash, so a commit that does not touch the
    /// plugin shows none.
    pub hash: String,
}

impl Bundle {
    /// Lowercase hex SHA-256 of the bundle's canonical JSON without `hash`. The order of the
    /// input never changes it: maps are `BTreeMap`s and [`read_plugin`] sorts every list.
    pub fn compute_hash(&self) -> String {
        #[derive(Serialize)]
        struct Content<'a> {
            name: &'a str,
            display: &'a Display,
            skills: &'a [Skill],
            servers: &'a [Server],
            unsupported: &'a [Unsupported],
        }
        let content = Content {
            name: &self.name,
            display: &self.display,
            skills: &self.skills,
            servers: &self.servers,
            unsupported: &self.unsupported,
        };
        #[allow(
            clippy::expect_used,
            reason = "these types have only string keys and no floats, so serializing cannot fail"
        )]
        let json = serde_json::to_vec(&content).expect("a bundle serializes");
        Sha256::digest(json)
            .iter()
            .fold(String::with_capacity(64), |mut hex, byte| {
                let _ = write!(hex, "{byte:02x}");
                hex
            })
    }

    /// Whether the plugin gives the bots anything: a skill or a server. One that does not is
    /// listed but cannot be installed.
    pub fn installable(&self) -> bool {
        !self.skills.is_empty() || !self.servers.is_empty()
    }
}

/// What a plugin's page shows of it, from Claude's manifest fields or Codex's `interface`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Display {
    /// The name to show, when it differs from the plugin's name.
    pub display_name: Option<String>,
    /// What it does.
    pub description: Option<String>,
    /// Who made it.
    pub author: Option<String>,
    /// Its web page.
    pub homepage: Option<String>,
    /// Its version, as the plugin writes it.
    pub version: Option<String>,
    /// Suggested requests, in the author's order. An omitted list keeps older bundle hashes valid.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub examples: Vec<String>,
}

/// One skill of a plugin, installed as written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    /// The skill's directory name (the plugin's name for a root `SKILL.md`).
    pub name: String,
    /// `SKILL.md` and the skill directory's other text files, by their path from it.
    pub files: BTreeMap<String, String>,
    /// Tools of other apps that the skill names, sorted.
    pub mentions: Vec<String>,
    /// Those of [`Skill::mentions`] that Jian has nothing for, sorted.
    pub without_counterpart: Vec<String>,
}

/// A part of a plugin that Jian does not support, listed so the owner knows what is missing.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unsupported {
    /// What kind of part it is.
    pub kind: UnsupportedKind,
    /// The part's name, or the path where it was found.
    pub name: String,
    /// Why Jian does not use it, for the owner.
    pub reason: String,
}

/// The kinds of plugin part Jian does not support.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UnsupportedKind {
    /// A slash command.
    Command,
    /// A subagent definition.
    Agent,
    /// Hooks, which run code on events.
    Hook,
    /// A language server.
    Lsp,
    /// An output style.
    OutputStyle,
    /// A theme.
    Theme,
    /// Executables in `bin/`.
    Bin,
    /// A monitor.
    Monitor,
    /// A workflow.
    Workflow,
    /// A Codex app.
    App,
    /// Another plugin this one depends on.
    Dependency,
    /// An MCP server Jian cannot run.
    Server,
    /// A path in a manifest that leaves the plugin's directory.
    Path,
}

/// The bundle of a plugin from its files. `entry_name` is the plugin's name in the marketplace,
/// used when the plugin has no manifest. Errors only on a manifest that is not JSON: every other
/// problem is a part listed in [`Bundle::unsupported`].
pub fn read_plugin(entry_name: &str, tree: &FileTree) -> Result<Bundle, FormatError> {
    let manifest = manifest::find(tree)?;
    let name = manifest
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(entry_name)
        .to_owned();
    let mut unsupported = manifest::unsupported(&manifest, tree);
    let skills = skills::read(&name, &manifest, tree, &mut unsupported);
    let servers = servers::read(&manifest, tree, &mut unsupported);
    unsupported.sort();
    unsupported.dedup();
    let mut bundle = Bundle {
        display: manifest::display(&manifest),
        name,
        skills,
        servers,
        unsupported,
        hash: String::new(),
    };
    bundle.hash = bundle.compute_hash();
    Ok(bundle)
}
