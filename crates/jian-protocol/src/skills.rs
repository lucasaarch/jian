//! Skills: the JSON bodies of `/v1/skills*` and `/v1/agents/{id}/skills*`.
//!
//! A skill is `SKILL.md` text, so a write sends the markdown and the gateway parses it; a read
//! gives the parts. The library is the home's.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Where a skill came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SkillOriginView {
    /// Ships in the Jian binary: read-only.
    Builtin,
    /// Written in Jian.
    User,
    /// Imported from a `SKILL.md` in a git repository.
    Git {
        /// The `https://` address of the repository.
        url: String,
        /// The folder in the repository; empty for its root.
        path: String,
        /// The branch, tag or commit.
        reference: String,
    },
}

/// A skill in a list: no instructions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SkillSummary {
    /// The name, unique in the workspace.
    pub name: String,
    /// When to use it.
    pub description: String,
    /// Where it came from.
    pub origin: SkillOriginView,
    /// The creating agent's display name, if the skill was written by an agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub created_by: Option<String>,
    /// Grows with each change to what it says; `0` for a built-in skill.
    #[ts(type = "number")]
    pub version: i64,
    /// The tools a run must have for the skill to be offered; empty when it needs none.
    pub requires_tools: Vec<String>,
    /// Switched on in the workspace. One that is off is offered to no agent, whatever was chosen
    /// for it.
    pub available: bool,
    /// When it was last changed, UTC ISO 8601; `null` for a built-in skill.
    pub updated_at: Option<String>,
}

/// One skill, with its text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SkillView {
    /// The list entry.
    #[serde(flatten)]
    pub summary: SkillSummary,
    /// The body of the `SKILL.md`.
    pub instructions: String,
    /// The license the `SKILL.md` names, if any.
    pub license: Option<String>,
    /// When it was made, UTC ISO 8601; `null` for a built-in skill.
    pub created_at: Option<String>,
}

/// `GET /v1/skills`: the built-in skills, then the library's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SkillsList {
    /// The skills.
    pub items: Vec<SkillSummary>,
    /// How many the library may hold.
    pub limit: u32,
    /// Read-only skills from marketplace plugins installed in the workspace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub plugin_skills: Option<Vec<PluginSkillSummary>>,
}

/// A skill supplied by an installed workspace plugin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginSkillSummary {
    /// The installation containing the skill.
    pub install_id: String,
    /// The plugin's name in the workspace.
    pub plugin: String,
    /// The name inside the plugin.
    pub name: String,
    /// When to use it.
    pub description: String,
}

/// The read-only detail of a skill provided by an installed plugin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct PluginSkillDetail {
    /// Information displayed in the catalog.
    #[serde(flatten)]
    pub summary: PluginSkillSummary,
    /// The Markdown body.
    pub instructions: String,
}

/// `POST /v1/skills` and `PUT /v1/skills/{name}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct WriteSkillRequest {
    /// The whole `SKILL.md`: frontmatter with `name` and `description`, then the instructions. On
    /// a `PUT` its name must be the one in the path.
    pub markdown: String,
    /// `PUT` only: the version read; the write fails with 409 if it changed since.
    #[serde(default)]
    #[ts(type = "number | null")]
    pub expected_version: Option<i64>,
}

/// `PATCH /v1/skills/{name}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SwitchSkillRequest {
    /// On in the workspace, or off for every agent.
    pub available: bool,
}

/// The kind of a skill source a client may import from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub enum SkillSourceKind {
    /// A git repository, on any host, over HTTPS.
    Git,
}

/// Where to import a skill from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SkillSourceView {
    /// What kind of source it is.
    pub kind: SkillSourceKind,
    /// The `https://` address of the repository.
    pub url: String,
    /// The folder with the `SKILL.md`, or the file; left out for the repository's root.
    #[serde(default)]
    pub path: Option<String>,
    /// A branch, tag or commit; left out for the default branch.
    #[serde(default)]
    pub reference: Option<String>,
}

/// `POST /v1/skills/import`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct ImportSkillRequest {
    /// Where the skill is. Importing again the same repository and path brings the new text in
    /// as a new version.
    pub source: SkillSourceView,
}

/// One past text of a skill.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SkillVersionView {
    /// Its version.
    #[ts(type = "number")]
    pub version: i64,
    /// When to use it, then.
    pub description: String,
    /// The instructions, then.
    pub instructions: String,
    /// When, UTC ISO 8601.
    pub authored_at: String,
}

/// `GET /v1/skills/{name}/versions`: newest first, the current text on top.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SkillVersions {
    /// The versions.
    pub items: Vec<SkillVersionView>,
}

/// A skill and whether an agent uses it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentSkillView {
    /// The skill.
    #[serde(flatten)]
    pub skill: SkillSummary,
    /// The agent is offered it: a library skill someone switched on, a built-in one not switched
    /// off.
    pub enabled: bool,
}

/// `GET /v1/agents/{id}/skills`: every skill, with the agent's choice.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct AgentSkillsList {
    /// The skills.
    pub items: Vec<AgentSkillView>,
}

/// `PUT /v1/agents/{id}/skills/{name}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SetAgentSkillRequest {
    /// Offer the skill to the agent or not.
    pub enabled: bool,
}

/// The delta of `skill.deleted`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[cfg_attr(feature = "ts-export", ts(export))]
#[serde(rename_all = "camelCase")]
pub struct SkillGone {
    /// The name of the skill that is no longer in the library.
    pub name: String,
}
