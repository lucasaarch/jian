//! A plugin's skills: `skills/<name>/SKILL.md`, the directories a manifest names, or a root
//! `SKILL.md` when there is nothing else.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use crate::bundle::{Skill, Unsupported};
use crate::counterparts::{mentions, without_counterpart};
use crate::manifest::{inside_or_refuse, paths};
use crate::paths::join;
use crate::tree::FileTree;

const SKILL_FILE: &str = "SKILL.md";

/// The plugin's skills, sorted by name; a name found twice keeps the first.
pub(crate) fn read(
    plugin: &str,
    manifest: &Map<String, Value>,
    tree: &FileTree,
    unsupported: &mut Vec<Unsupported>,
) -> Vec<Skill> {
    // A manifest's paths add to `skills/`: reading both is right whichever way an app takes them.
    let mut dirs = vec!["skills".to_owned()];
    dirs.extend(
        paths(manifest, "skills")
            .into_iter()
            .filter_map(|path| inside_or_refuse(path, unsupported)),
    );
    let mut skills: BTreeMap<String, Skill> = BTreeMap::new();
    for dir in &dirs {
        if dir.is_empty() {
            // The root as a skills directory is the root `SKILL.md`, handled below.
            continue;
        }
        if tree.get(&join(dir, SKILL_FILE)).is_some() {
            let name = dir.rsplit('/').next().unwrap_or(dir);
            skills
                .entry(name.to_owned())
                .or_insert_with(|| skill(name, dir, tree));
            continue;
        }
        for (rest, _) in tree.under(dir) {
            if let Some(name) = rest
                .strip_suffix("/SKILL.md")
                .filter(|name| !name.contains('/'))
            {
                skills
                    .entry(name.to_owned())
                    .or_insert_with(|| skill(name, &join(dir, name), tree));
            }
        }
    }
    if skills.is_empty() && tree.get(SKILL_FILE).is_some() {
        skills.insert(plugin.to_owned(), skill(plugin, "", tree));
    }
    skills.into_values().collect()
}

fn skill(name: &str, dir: &str, tree: &FileTree) -> Skill {
    let files: BTreeMap<String, String> = tree
        .under(dir)
        .map(|(path, text)| (path.to_owned(), text.to_owned()))
        .collect();
    // Every file of the skill counts: the bot reads its references as it reads `SKILL.md`.
    let mut mentions: Vec<String> = files.values().flat_map(|text| mentions(text)).collect();
    mentions.sort();
    mentions.dedup();
    Skill {
        name: name.to_owned(),
        without_counterpart: without_counterpart(&mentions),
        mentions,
        files,
    }
}
