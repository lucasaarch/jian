//! The built-in skills and what one run may offer an agent.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use jian_plugin_formats::COUNTERPARTS;
use jian_store::{AgentId, AgentPluginSkill, Database, Skill, SkillText, StoreError, TenantCtx};

use crate::parse::{SkillError, parse_skill};

/// A built-in skill as shipped: its name and the `SKILL.md` text, embedded in the binary.
#[derive(Clone, Copy, Debug)]
pub struct BuiltinSkill {
    /// The name, which must be the one in the frontmatter.
    pub name: &'static str,
    /// The whole `SKILL.md`.
    pub markdown: &'static str,
}

/// A skill supplied by a registered plugin. It is offered only while the run has its required
/// tools, and its names remain namespaced under that plugin.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProvidedPluginSkill {
    /// The registered plugin id.
    pub plugin: String,
    /// Stable name within the plugin.
    pub name: String,
    /// When to use the skill.
    pub description: String,
    /// The skill body to read.
    pub instructions: String,
    /// Tool names or trailing-`*` prefixes required in this run.
    pub requires_tools: Vec<String>,
}

/// The core's built-in skills, from `skills/builtin/` at the repository's root. A new file there
/// is listed here; a test fails when the two differ.
pub const CORE_BUILTINS: &[BuiltinSkill] = &[
    BuiltinSkill {
        name: "about-jian",
        markdown: include_str!("../../../skills/builtin/about-jian.md"),
    },
    BuiltinSkill {
        name: "coding",
        markdown: include_str!("../../../skills/builtin/coding.md"),
    },
    BuiltinSkill {
        name: "computer",
        markdown: include_str!("../../../skills/builtin/computer.md"),
    },
    BuiltinSkill {
        name: "people",
        markdown: include_str!("../../../skills/builtin/people.md"),
    },
    BuiltinSkill {
        name: "skill-creator",
        markdown: include_str!("../../../skills/builtin/skill-creator.md"),
    },
];

/// The most of a skill's description that the index tells, in characters.
const MAX_INDEX_CHARS: usize = 1024;

/// A skill one run offers to an agent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunSkill {
    /// The name.
    pub name: String,
    /// When to use it: what the agent sees up front.
    pub description: String,
    /// The text the agent reads when it opens the skill.
    pub instructions: String,
    /// The license its `SKILL.md` names.
    pub license: Option<String>,
    /// The tools a run needs for it to be offered; empty when it needs none.
    pub requires_tools: Vec<String>,
    /// Whether it ships in the binary rather than being the workspace's.
    pub builtin: bool,
    /// The plugin it comes from, for a skill of an installed plugin (named `<plugin>:<skill>`).
    pub plugin: Option<String>,
    /// The skill folder's other files, by path, which the agent reads by name.
    pub files: BTreeMap<String, String>,
}

/// The skills of one run, in the order they are offered: built-in first, then the library's.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RunSkills(Vec<RunSkill>);

impl RunSkills {
    /// Every skill offered.
    #[must_use]
    pub fn skills(&self) -> &[RunSkill] {
        &self.0
    }

    /// One skill, by name.
    #[must_use]
    pub fn get(&self, name: &str) -> Option<&RunSkill> {
        self.0.iter().find(|s| s.name == name)
    }

    /// What the run tells the agent once when it carries a skill written for Claude Code or Codex:
    /// which of its own tools stand for the tool names those skills use. Built from
    /// [`COUNTERPARTS`] and `tools`, the run's tools: a counterpart the run lacks is left out, so
    /// no tool the run does not have is named. `None` with no plugin skill, or nothing to say.
    #[must_use]
    pub fn glossary(&self, tools: &[&str]) -> Option<String> {
        if !self.0.iter().any(|skill| skill.plugin.is_some()) {
            return None;
        }
        // Foreign names that share the same tools of this run go on one line.
        let mut lines: Vec<(Vec<&str>, Vec<&str>)> = Vec::new();
        for counterpart in COUNTERPARTS {
            let present: Vec<&str> = counterpart
                .jian
                .iter()
                .copied()
                .filter(|tool| tools.contains(tool))
                .collect();
            if present.is_empty() {
                continue;
            }
            match lines.iter_mut().find(|(_, ours)| *ours == present) {
                Some((foreign, _)) => foreign.push(counterpart.foreign),
                None => lines.push((vec![counterpart.foreign], present)),
            }
        }
        if lines.is_empty() {
            return None;
        }
        let quoted = |names: &[&str]| {
            names
                .iter()
                .map(|name| format!("`{name}`"))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let lines: Vec<String> = lines
            .iter()
            .map(|(foreign, ours)| format!("- {} → {}", quoted(foreign), quoted(ours)))
            .collect();
        Some(format!(
            "Skills named `<plugin>:<skill>` were written for another app and may name its tools. \
             Use yours for them:\n{}",
            lines.join("\n")
        ))
    }

    /// The index the agent reads up front: one line per skill, its name and when to use it. It goes
    /// with every request, so one that goes on is told by its start.
    #[must_use]
    pub fn index(&self) -> String {
        self.0
            .iter()
            .map(|s| {
                let mut told: String = s.description.chars().take(MAX_INDEX_CHARS).collect();
                if told.len() < s.description.len() {
                    told.push('…');
                }
                format!("- {}: {told}", s.name)
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}

/// The built-in skills of a run: the core's, and the plugins' once they exist.
#[derive(Clone, Debug, Default)]
pub struct Catalog {
    builtins: Vec<RunSkill>,
    plugin_skills: Vec<ProvidedPluginSkill>,
}

/// Whether every tool a skill requires is among the run's. A trailing `*` is a prefix.
fn available(requires: &[String], tools: &[&str]) -> bool {
    requires.iter().all(|need| match need.strip_suffix('*') {
        Some(prefix) => tools.iter().any(|t| t.starts_with(prefix)),
        None => tools.contains(&need.as_str()),
    })
}

fn run_skill(name: String, text: SkillText, builtin: bool) -> RunSkill {
    RunSkill {
        name,
        description: text.description,
        instructions: text.instructions,
        license: text.license,
        requires_tools: text.requires_tools,
        builtin,
        plugin: None,
        files: BTreeMap::new(),
    }
}

/// A plugin's skill as a run offers it: `<plugin>:<skill>`, which no library or built-in name can
/// be (they have no `:`), and its files named at the end of what the agent reads, so it knows to
/// ask for them.
fn plugin_skill(chosen: AgentPluginSkill) -> RunSkill {
    let AgentPluginSkill { plugin, skill, .. } = chosen;
    let mut instructions = skill.instructions;
    if !skill.files.is_empty() {
        let names: Vec<String> = skill.files.keys().map(|path| format!("`{path}`")).collect();
        let _ = write!(
            instructions,
            "\n\n[This skill has these files, read with the `skill` tool and its `file`: {}.]",
            names.join(", ")
        );
    }
    RunSkill {
        name: format!("{plugin}:{}", skill.name),
        description: skill.description,
        instructions,
        license: None,
        requires_tools: Vec::new(),
        builtin: false,
        plugin: Some(plugin),
        files: skill.files,
    }
}

impl Catalog {
    /// A catalog of these sets, one per source (the core, then each plugin). A skill that does
    /// not parse, whose name is not the one it declares, or that another set has too, is an
    /// error: a binary that ships it must not start.
    pub fn new(sets: &[&[BuiltinSkill]]) -> Result<Self, SkillError> {
        let mut catalog = Self::default();
        for builtin in sets.iter().flat_map(|set| set.iter()) {
            let (name, text) = parse_skill(builtin.markdown, Some(builtin.name))?;
            if name != builtin.name || catalog.is_builtin(&name) {
                return Err(SkillError::DuplicateBuiltin(name));
            }
            catalog.builtins.push(run_skill(name, text, true));
        }
        Ok(catalog)
    }

    /// The catalog of the core alone. The built-in text is tested to parse; should it not, the
    /// binary offers no built-in skill and says so in the log rather than not starting.
    #[must_use]
    pub fn core() -> Self {
        Self::new(&[CORE_BUILTINS]).unwrap_or_else(|error| {
            tracing::error!(%error, "the built-in skills are not valid; offering none");
            Self::default()
        })
    }

    /// Adds skills served by this build's registered plugins. They are not global built-ins and
    /// are offered only when every required tool is present in a particular run.
    #[must_use]
    pub fn with_plugin_skills(mut self, skills: Vec<ProvidedPluginSkill>) -> Self {
        self.plugin_skills = skills;
        self
    }

    /// Whether `name` is a built-in skill's.
    #[must_use]
    pub fn is_builtin(&self, name: &str) -> bool {
        self.builtins.iter().any(|s| s.name == name)
    }

    /// The built-in skills, whatever tools a run has.
    #[must_use]
    pub fn builtins(&self) -> &[RunSkill] {
        &self.builtins
    }

    /// Refuses a library skill that would take a built-in's name: two skills of one name would
    /// leave the agent not knowing which it read.
    pub fn check_name(&self, name: &str) -> Result<(), SkillError> {
        if self.is_builtin(name) {
            Err(SkillError::BuiltinName(name.to_owned()))
        } else {
            Ok(())
        }
    }

    /// Built-in skills and the skills enabled in the workspace library, provided their
    /// required tools are available. A library skill that shares a built-in's name (made before that
    /// built-in shipped) is left out: the built-in is the one offered.
    #[must_use]
    pub fn select(&self, library: &[Skill], off: &[String], tools: &[&str]) -> RunSkills {
        let builtin = self
            .builtins
            .iter()
            .filter(|skill| available(&skill.requires_tools, tools))
            .cloned();
        let library = library.iter()
            .filter(|skill| {
                if self.is_builtin(&skill.name) {
                    tracing::warn!(skill = %skill.name, "a library skill has a built-in skill's name; not offered");
                    return false;
                }
                !off.contains(&skill.name) && available(&skill.text.requires_tools, tools)
            })
            .map(|skill| run_skill(skill.name.clone(), skill.text.clone(), false));
        RunSkills(builtin.chain(library).collect())
    }

    /// [`select`](Self::select) for the workspace, with skills from the installed plugins
    /// confirmed by the run's machine, as `<plugin>:<skill>`. Workspace library switches apply
    /// to the skills created or imported into that library.
    pub async fn skills_for_run(
        &self,
        db: &Database,
        ctx: &TenantCtx,
        agent: &AgentId,
        tools: &[&str],
        ready_plugins: &[jian_store::PluginInstallId],
    ) -> Result<RunSkills, StoreError> {
        let workspace = db.workspace_agent_skills(ctx, agent).await?;
        let mut skills = self.select(&workspace.library, &workspace.off, tools);
        let installed_plugins = db.agent_plugin_skills(ctx, agent).await?;
        skills.0.extend(
            installed_plugins
                .into_iter()
                .filter(|chosen| chosen.enabled && ready_plugins.contains(&chosen.install))
                .map(plugin_skill),
        );
        skills.0.extend(
            self.plugin_skills
                .iter()
                .filter(|skill| available(&skill.requires_tools, tools))
                .cloned()
                .map(provided_plugin_skill),
        );
        Ok(skills)
    }
}

fn provided_plugin_skill(skill: ProvidedPluginSkill) -> RunSkill {
    RunSkill {
        name: format!("{}:{}", skill.plugin, skill.name),
        description: skill.description,
        instructions: skill.instructions,
        license: None,
        requires_tools: skill.requires_tools,
        builtin: false,
        plugin: Some(skill.plugin),
        files: BTreeMap::new(),
    }
}
