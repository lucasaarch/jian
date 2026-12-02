//! The home's skill library: `SKILL.md` text that an agent reads when it fits the task.
//!
//! A skill is not a plugin and runs nothing. The built-in ones ship in the binary and are not
//! here; this is what the owner wrote or imported. Parsing a `SKILL.md` and knowing the built-in
//! names belong to `jian-skills`: the store keeps what it is given, checks every bound again (it
//! is the last line before the table) and holds the rules that need the rows: one name, at most
//! [`MAX_LIBRARY_SKILLS`].
//!
//! The library is the home's: whoever is signed in reads and changes all of it, and what an agent
//! uses of it is the agent's own choice (`agent_skills`).
//!
//! # Versions
//!
//! Each change to what a skill says bumps `version` and keeps the superseded text in
//! `skill_versions`, so an edit and an import over it are both undoable by reading the history.
//! An edit that says what is already there changes nothing and bumps nothing.
//!
//! # Opt-in
//!
//! A library skill is offered to an agent only once someone switched it on for that agent; a
//! built-in one is offered unless it was switched off. The old Jian offered every skill to every
//! agent except a few opt-in ones; an agent here is a bot with a job of its own, and the old
//! default would put every skill of the home in the context of each of them.

mod agent;
mod library;

use sqlx::PgConnection;

use crate::StoreError;
use crate::machines::iso;
use crate::tokens::subject_id;

subject_id! {
    /// A skill of a tenant's library.
    SkillId,
}

/// The most skills a home's library holds.
pub const MAX_LIBRARY_SKILLS: usize = 60;
/// The longest skill name, in characters.
pub const MAX_SKILL_NAME_CHARS: usize = 64;
/// The most tool names a skill may require.
pub const MAX_SKILL_REQUIRED_TOOLS: usize = 20;
/// The longest tool name or pattern a skill may require, in characters.
pub const MAX_SKILL_TOOL_CHARS: usize = 64;

/// Where a library skill came from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SkillSource {
    /// Written in Jian.
    User,
    /// Imported from a `SKILL.md` in a git repository, on any host.
    Git {
        /// The `https://` address of the repository.
        url: String,
        /// The folder (or file) in the repository; empty for its root.
        path: String,
        /// The branch, tag or commit; `HEAD` when none was named.
        reference: String,
    },
}

/// What a skill says: the part that has versions.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SkillText {
    /// When to use it: what the agent's index shows.
    pub description: String,
    /// The body of the `SKILL.md`.
    pub instructions: String,
    /// The license the frontmatter names.
    pub license: Option<String>,
    /// Tool names (a trailing `*` makes a prefix) the run must have for it to be offered.
    pub requires_tools: Vec<String>,
}

/// A skill to add.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SkillDraft {
    /// Its name: `[a-z0-9_-]{1,64}`.
    pub name: String,
    /// What it says.
    pub text: SkillText,
    /// Where it came from.
    pub source: SkillSource,
}

/// One skill of the library.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Skill {
    /// Its id.
    pub id: SkillId,
    /// Its name.
    pub name: String,
    /// What it says now.
    pub text: SkillText,
    /// Where it came from.
    pub source: SkillSource,
    /// How many times what it says has changed, plus one.
    pub version: i64,
    /// When it was added, UTC ISO 8601.
    pub created_at: String,
    /// When the current version was written, UTC ISO 8601.
    pub updated_at: String,
}

/// One version of a skill's text, current or superseded.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SkillVersion {
    /// Its number.
    pub version: i64,
    /// What it said.
    pub text: SkillText,
    /// When, UTC ISO 8601.
    pub authored_at: String,
}

/// What an agent uses of the library, as the runtime reads it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AgentSkills {
    /// The library skills switched on for the agent, oldest first.
    pub library: Vec<Skill>,
    /// The built-in skills switched off for it, by name.
    pub disabled_builtins: Vec<String>,
    /// The skills switched off in the whole home, by name, whatever was chosen for it.
    pub off: Vec<String>,
}

/// Whether `name` is a skill name: `[a-z0-9_-]{1,64}`.
#[must_use]
pub fn valid_skill_name(name: &str) -> bool {
    (1..=MAX_SKILL_NAME_CHARS).contains(&name.chars().count())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

fn valid_tool_pattern(tool: &str) -> bool {
    let body = tool.strip_suffix('*').unwrap_or(tool);
    !tool.is_empty()
        && tool.chars().count() <= MAX_SKILL_TOOL_CHARS
        && body
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// The first rule `text` breaks, in words with no value in them. `jian-skills` uses it to refuse
/// a `SKILL.md` before it reaches the store, with the store's own bounds.
#[must_use]
pub fn text_problem(text: &SkillText) -> Option<&'static str> {
    if text.description.trim().is_empty() {
        return Some("a skill has to say when it is used");
    }
    if text.instructions.trim().is_empty() {
        return Some("a skill has to say what is done");
    }
    if text.requires_tools.len() > MAX_SKILL_REQUIRED_TOOLS
        || !text.requires_tools.iter().all(|t| valid_tool_pattern(t))
    {
        return Some("a skill's required tools are up to 20 names of lowercase letters and digits");
    }
    None
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    name: String,
    description: String,
    instructions: String,
    license: Option<String>,
    requires_tools: Vec<String>,
    source_kind: String,
    source_ref: Option<serde_json::Value>,
    version: i64,
    created_at: String,
    updated_at: String,
}

impl TryFrom<Row> for Skill {
    type Error = StoreError;

    fn try_from(row: Row) -> Result<Self, StoreError> {
        let unknown =
            || StoreError::InvalidWorkspace("a stored skill has a source this build does not know");
        let source = match (row.source_kind.as_str(), row.source_ref) {
            ("user", _) => SkillSource::User,
            ("git", Some(spec)) => {
                let part = |key: &str| spec.get(key).and_then(|v| v.as_str()).map(str::to_owned);
                SkillSource::Git {
                    url: part("url").ok_or_else(unknown)?,
                    path: part("path").ok_or_else(unknown)?,
                    reference: part("reference").ok_or_else(unknown)?,
                }
            }
            _ => return Err(unknown()),
        };
        Ok(Self {
            id: SkillId::new(row.id),
            name: row.name,
            text: SkillText {
                description: row.description,
                instructions: row.instructions,
                license: row.license,
                requires_tools: row.requires_tools,
            },
            source,
            version: row.version,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
    }
}

pub(crate) const SKILL_COLUMNS: &str = concat!(
    "s.id, s.name, s.description, s.instructions, s.license, s.requires_tools, \
     s.source_kind, s.source_ref, s.version, ",
    iso!("s.created_at"),
    " AS created_at, ",
    iso!("s.updated_at"),
    " AS updated_at"
);

fn source_columns(source: &SkillSource) -> (&'static str, Option<serde_json::Value>) {
    match source {
        SkillSource::User => ("user", None),
        SkillSource::Git {
            url,
            path,
            reference,
        } => (
            "git",
            Some(serde_json::json!({ "url": url, "path": path, "reference": reference })),
        ),
    }
}

async fn by_name(tx: &mut PgConnection, name: &str) -> Result<Option<Skill>, StoreError> {
    let row: Option<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {SKILL_COLUMNS} FROM skills s WHERE s.name = $1"
    )))
    .bind(name)
    .fetch_optional(tx)
    .await
    .map_err(StoreError::query("read a skill"))?;
    row.map(Skill::try_from).transpose()
}

/// The names switched off in the home.
async fn off(tx: &mut PgConnection) -> Result<Vec<String>, StoreError> {
    sqlx::query_scalar("SELECT name FROM skills_off ORDER BY name")
        .fetch_all(tx)
        .await
        .map_err(StoreError::query("read the skills that are off"))
}

/// A superseded text, as `skill_versions` keeps it.
#[derive(sqlx::FromRow)]
struct Old {
    version: i64,
    description: String,
    instructions: String,
    license: Option<String>,
    requires_tools: Vec<String>,
    authored_at: String,
}
