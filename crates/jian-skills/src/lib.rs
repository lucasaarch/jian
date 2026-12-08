//! Skills: `SKILL.md` text that an agent reads when it fits the task.
//!
//! A skill is not a plugin and runs nothing. This crate holds what is about the text, apart from
//! the rows (`jian-store`) and the routes (`jian-server`):
//!
//! - [`parse_skill`]: a `SKILL.md` (frontmatter and body) into a name and a
//!   [`SkillText`](jian_store::SkillText), refusing what is over a bound instead of cutting it.
//! - [`Catalog`]: Jian's built-in skills, which ship in the binary (`skills/builtin/*.md`), and
//!   skills provided by registered plugins; plugin skills are namespaced and tool-gated.
//! - [`Catalog::select`] and [`Catalog::skills_for_run`]: the skills one run may offer an agent.
//! - [`fetch`]: a `SKILL.md` fetched from any git repository over HTTPS, with the `git` program.
//!
//! # No skill cites a tool the run lacks
//!
//! A skill that says "call `foo_bar`" in a run with no `foo_bar` makes the agent promise what it
//! cannot do. A skill therefore declares the tools it needs in a `requires-tools` frontmatter
//! field (names, or a prefix with a trailing `*`), and a run offers it only when every one of
//! them is among the run's tools. A skill without the field must not name any tool; the built-in
//! ones are tested for that.
//!
//! # Where plugins come in
//!
//! Registered plugins provide [`ProvidedPluginSkill`] values to
//! [`Catalog::with_plugin_skills`]. A run offers one only when its declared tools are present,
//! under `<plugin>:<skill>`; plugin guidance is not part of Jian's global built-in catalog or
//! workspace library.

mod catalog;
mod git;
mod parse;

pub use catalog::{BuiltinSkill, CORE_BUILTINS, Catalog, ProvidedPluginSkill, RunSkill, RunSkills};
pub use git::{FetchedSkill, GitAccess, GitSource, MAX_FETCH_BYTES, MAX_SKILL_FILE_BYTES, fetch};
pub use parse::{SkillError, parse_skill};
