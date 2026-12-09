//! A plugin's manifest, in Claude's, Codex's or the portable layout, and the parts it carries that
//! Jian does not support.

use serde_json::{Map, Value};

use crate::FormatError;
use crate::bundle::{Display, MAX_EXAMPLE_CHARS, MAX_EXAMPLES, Unsupported, UnsupportedKind};
use crate::paths::inside;
use crate::tree::FileTree;

/// Where a manifest may be, in lookup order. Claude's is optional: without one the plugin is its
/// directory.
const MANIFESTS: [&str; 3] = [
    ".claude-plugin/plugin.json",
    ".codex-plugin/plugin.json",
    "plugin.json",
];

/// The first manifest the plugin has, as a JSON object; empty when it has none. Unknown keys are
/// kept and ignored, so a newer format still reads.
pub(crate) fn find(tree: &FileTree) -> Result<Map<String, Value>, FormatError> {
    let Some((file, text)) = MANIFESTS
        .iter()
        .find_map(|file| tree.get(file).map(|text| (file, text)))
    else {
        return Ok(Map::new());
    };
    let invalid = |message: String| FormatError::Json {
        file: (*file).to_owned(),
        message,
    };
    match serde_json::from_str(text).map_err(|error| invalid(error.to_string()))? {
        Value::Object(map) => Ok(map),
        _ => Err(invalid("it is not a JSON object".to_owned())),
    }
}

/// Codex's display fields: in its own manifest, or under the portable manifest's OpenAI settings.
fn interface(manifest: &Map<String, Value>) -> Option<&Value> {
    manifest.get("interface").or_else(|| {
        manifest
            .get("extensions")?
            .get("com.openai")?
            .get("interface")
    })
}

pub(crate) fn display(manifest: &Map<String, Value>) -> Display {
    let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_owned);
    let top = |key: &str| text(manifest.get(key));
    let codex = |key: &str| text(interface(manifest).and_then(|interface| interface.get(key)));
    let author = manifest.get("author");
    Display {
        display_name: top("displayName").or_else(|| codex("displayName")),
        description: top("description")
            .or_else(|| codex("shortDescription"))
            .or_else(|| codex("longDescription")),
        author: text(author.and_then(|author| author.get("name")))
            .or_else(|| text(author))
            .or_else(|| codex("developerName")),
        homepage: top("homepage"),
        version: top("version"),
        examples: examples(manifest),
    }
}

fn examples(manifest: &Map<String, Value>) -> Vec<String> {
    let prompts = match manifest
        .get("examples")
        .or_else(|| interface(manifest)?.get("defaultPrompt"))
    {
        Some(Value::Array(prompts)) => prompts.as_slice(),
        Some(prompt @ Value::String(_)) => std::slice::from_ref(prompt),
        _ => return Vec::new(),
    };
    let mut examples = Vec::new();
    for prompt in prompts.iter().filter_map(Value::as_str) {
        let prompt = prompt.trim();
        if prompt.is_empty()
            || prompt.contains(char::is_control)
            || prompt.chars().count() > MAX_EXAMPLE_CHARS
            || examples.iter().any(|example| example == prompt)
        {
            continue;
        }
        examples.push(prompt.to_owned());
        if examples.len() == MAX_EXAMPLES {
            break;
        }
    }
    examples
}

/// The paths a manifest key gives, as a string or a list of strings.
pub(crate) fn paths<'a>(manifest: &'a Map<String, Value>, key: &str) -> Vec<&'a str> {
    match manifest.get(key) {
        Some(Value::String(path)) => vec![path],
        Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    }
}

/// `path`, if it stays inside the plugin; otherwise it is listed as refused and never read.
pub(crate) fn inside_or_refuse(path: &str, unsupported: &mut Vec<Unsupported>) -> Option<String> {
    let resolved = inside(path);
    if resolved.is_none() {
        unsupported.push(Unsupported {
            kind: UnsupportedKind::Path,
            name: path.to_owned(),
            reason: "the path leaves the plugin's directory, so Jian does not read it".to_owned(),
        });
    }
    resolved
}

/// Directories of parts Jian does not support, and whether each file in one is a part of its own
/// (a command per file) or the directory is one part (hooks and their scripts).
const DIRS: [(&str, UnsupportedKind, bool); 8] = [
    ("commands", UnsupportedKind::Command, true),
    ("agents", UnsupportedKind::Agent, true),
    ("hooks", UnsupportedKind::Hook, false),
    ("output-styles", UnsupportedKind::OutputStyle, true),
    ("themes", UnsupportedKind::Theme, true),
    ("bin", UnsupportedKind::Bin, false),
    ("monitors", UnsupportedKind::Monitor, true),
    ("workflows", UnsupportedKind::Workflow, true),
];

/// Files of parts Jian does not support.
const FILES: [(&str, UnsupportedKind); 2] = [
    (".lsp.json", UnsupportedKind::Lsp),
    (".app.json", UnsupportedKind::App),
];

/// Manifest keys of parts Jian does not support.
const KEYS: [(&str, UnsupportedKind); 9] = [
    ("commands", UnsupportedKind::Command),
    ("agents", UnsupportedKind::Agent),
    ("hooks", UnsupportedKind::Hook),
    ("lspServers", UnsupportedKind::Lsp),
    ("outputStyles", UnsupportedKind::OutputStyle),
    ("themes", UnsupportedKind::Theme),
    ("monitors", UnsupportedKind::Monitor),
    ("workflows", UnsupportedKind::Workflow),
    ("apps", UnsupportedKind::App),
];

fn reason(kind: UnsupportedKind) -> &'static str {
    match kind {
        UnsupportedKind::Command => "Jian has no slash commands",
        UnsupportedKind::Agent => "Jian does not take subagents from a plugin",
        UnsupportedKind::Hook => "hooks run code, and Jian runs no code from a plugin",
        UnsupportedKind::Lsp => "Jian does not run language servers",
        UnsupportedKind::OutputStyle => "Jian has no output styles",
        UnsupportedKind::Theme => "Jian does not take themes from a plugin",
        UnsupportedKind::Bin => "these are programs, and Jian runs no code from a plugin",
        UnsupportedKind::Monitor => "Jian does not run monitors",
        UnsupportedKind::Workflow => "Jian does not run plugin workflows",
        UnsupportedKind::App => "Jian does not run Codex apps",
        UnsupportedKind::Dependency => "Jian does not install a plugin's dependencies",
        UnsupportedKind::Server => "Jian cannot run this MCP server",
        UnsupportedKind::Path => "the path leaves the plugin's directory",
    }
}

fn part(kind: UnsupportedKind, name: impl Into<String>) -> Unsupported {
    Unsupported {
        kind,
        name: name.into(),
        reason: reason(kind).to_owned(),
    }
}

/// Every part of the plugin that Jian does not support, from its directories, files and manifest.
pub(crate) fn unsupported(manifest: &Map<String, Value>, tree: &FileTree) -> Vec<Unsupported> {
    let mut found = Vec::new();
    for (dir, kind, each) in DIRS {
        let mut items = tree.under(dir).map(|(rest, _)| rest).peekable();
        if !each {
            if items.peek().is_some() {
                found.push(part(kind, dir));
            }
            continue;
        }
        for rest in items {
            // `commands/release.md` is `release`; a subdirectory is one part, named after it.
            let first = rest.split('/').next().unwrap_or(rest);
            let name = first.rsplit_once('.').map_or(first, |(stem, _)| stem);
            found.push(part(kind, name));
        }
    }
    for (file, kind) in FILES {
        if tree.get(file).is_some() {
            found.push(part(kind, file));
        }
    }
    for (key, kind) in KEYS {
        if manifest.contains_key(key) {
            found.push(part(kind, key));
        }
    }
    if let Some(dependencies) = manifest.get("dependencies") {
        let names: Vec<&str> = match dependencies {
            Value::Array(items) => items
                .iter()
                .filter_map(|item| item.as_str().or_else(|| item.get("name")?.as_str()))
                .collect(),
            Value::Object(map) => map.keys().map(String::as_str).collect(),
            _ => Vec::new(),
        };
        if names.is_empty() {
            found.push(part(UnsupportedKind::Dependency, "dependencies"));
        }
        found.extend(
            names
                .into_iter()
                .map(|name| part(UnsupportedKind::Dependency, name)),
        );
    }
    found
}
