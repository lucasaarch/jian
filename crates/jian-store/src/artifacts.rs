//! Artifacts: what an agent makes for people to look at beside a conversation (a page, a
//! component, a document, a sheet, a diagram, slides), kept with every version it had.
//!
//! # Who sees one
//!
//! Every artifact of a home is its owner's: whoever is signed in to the home sees and changes all
//! of them. Outside the home, one opens only by its public link (see `artifacts::sharing`).
//!
//! The agent loop acts for a thread ([`ArtifactActor::Run`]): it sees the artifacts of its own
//! thread and of that thread's project, and nothing else, so a run can never read or change what
//! was made in a conversation it has no part in. [`artifact_visible_sql`] is the one place that
//! decides, and every statement here is built from it. One an actor does not see is `None`, never
//! an error that says it exists.
//!
//! # Versions
//!
//! The first version is made with the artifact. An agent's change is always a new version and no
//! version of an agent is ever written over. The owner's save is a new version too, except that
//! autosaves of one editing stretch (the same `edit_key`) rewrite the version that stretch began
//! while it is still the latest (see [`Database::save_artifact`]). Nothing here deletes a version
//! on its own: deleting the artifact does.
//!
//! # Threads and projects
//!
//! `thread_id` and `project_id` are plain links that go to `NULL` when what they point at is
//! deleted: an artifact outlives its conversation.

pub(crate) mod edits;
pub(crate) mod folders;
pub(crate) mod password;
pub(crate) mod sharing;

mod create;
mod reading;

use jian_core::{ArtifactKind, declared_tweaks};

use crate::StoreError;
use crate::agents::{AgentId, clean};
use crate::artifacts::folders::ArtifactFolderId;
use crate::artifacts::sharing::ArtifactVisibility;
use crate::machines::iso;
use crate::projects::ProjectId;
use crate::threads::ThreadId;
use crate::tokens::subject_id;

subject_id! {
    /// An artifact of a tenant.
    ArtifactId,
}

/// The longest title, in characters.
pub const MAX_ARTIFACT_TITLE_CHARS: usize = 120;

/// Who an operation on artifacts acts for.
#[derive(Clone, Copy, Debug)]
pub enum ArtifactActor<'a> {
    /// The home's owner: they see and change every artifact.
    Owner,
    /// The agent loop of a run in `thread`. It sees the artifacts of that thread and of the
    /// thread's project, and what it makes is the agent's, in that thread and project.
    Run {
        /// The thread the run is in.
        thread: &'a ThreadId,
        /// The agent that runs.
        agent: &'a AgentId,
    },
}

impl ArtifactActor<'_> {
    /// What the visibility rule binds: the run's thread, or nothing for the person.
    pub(crate) fn thread(&self) -> Option<&str> {
        match self {
            Self::Owner => None,
            Self::Run { thread, .. } => Some(thread.as_str()),
        }
    }

    /// Who a version this actor writes is by.
    pub(crate) fn author(&self) -> ArtifactAuthor {
        match self {
            Self::Owner => ArtifactAuthor::Owner,
            Self::Run { agent, .. } => ArtifactAuthor::Agent((*agent).clone()),
        }
    }
}

/// Who made an artifact or wrote a version of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ArtifactAuthor {
    /// An agent, with its tools.
    Agent(AgentId),
    /// The home's owner, in the panel. Stored as `member`.
    Owner,
}

impl ArtifactAuthor {
    /// `agent` or `member`, as stored, and the agent's id; the owner has none.
    pub(crate) fn parts(&self) -> (&'static str, Option<&str>) {
        match self {
            Self::Agent(id) => ("agent", Some(id.as_str())),
            Self::Owner => ("member", None),
        }
    }

    pub(crate) fn from_parts(kind: &str, id: Option<String>) -> Result<Self, StoreError> {
        match (kind, id) {
            ("agent", Some(id)) => Ok(Self::Agent(AgentId::new(id))),
            ("member", None) => Ok(Self::Owner),
            _ => Err(StoreError::InvalidWorkspace(
                "a stored artifact version has an unknown author",
            )),
        }
    }
}

/// One artifact, without its content.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Artifact {
    /// Its id.
    pub id: ArtifactId,
    /// Order of creation, for paging.
    pub seq: i64,
    /// What it is drawn as.
    pub kind: ArtifactKind,
    /// A short name for a list.
    pub title: String,
    /// The folder it is kept in, if any.
    pub folder: Option<ArtifactFolderId>,
    /// Pinned to the top of a list.
    pub pinned: bool,
    /// The thread it was made in, `None` once that is deleted or when it had none.
    pub thread: Option<ThreadId>,
    /// The project it belongs to, `None` for none.
    pub project: Option<ProjectId>,
    /// Who made it.
    pub created_by: ArtifactAuthor,
    /// The number of its latest version, counting from 1.
    pub version: i32,
    /// Whether its public link opens it.
    pub visibility: ArtifactVisibility,
    /// Its link asks for a password (only `external` has one). Never the password or the link:
    /// the link is read with [`Database::artifact_share`](crate::Database::artifact_share).
    pub has_password: bool,
    /// When, as ISO 8601.
    pub created_at: String,
    /// When it last changed, as ISO 8601.
    pub updated_at: String,
}

/// One version of an artifact, with its content.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArtifactVersion {
    /// The artifact.
    pub artifact: ArtifactId,
    /// Its number, from 1 with none skipped.
    pub version: i32,
    /// The whole source.
    pub content: String,
    /// For a React component, the object it declares as `tweaks`, as written; never the values
    /// someone tried it with.
    pub tweaks: Option<String>,
    /// Who wrote it.
    pub author: ArtifactAuthor,
    /// When, as ISO 8601.
    pub created_at: String,
}

/// A version in a list: who and when, without its content.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArtifactVersionInfo {
    /// Its number.
    pub version: i32,
    /// Who wrote it.
    pub author: ArtifactAuthor,
    /// How long its content is, in characters.
    pub chars: i64,
    /// When, as ISO 8601.
    pub created_at: String,
}

/// What a new artifact says.
#[derive(Clone, Debug)]
pub struct NewArtifact {
    /// What it is drawn as.
    pub kind: ArtifactKind,
    /// Its title.
    pub title: String,
    /// The whole source of its first version.
    pub content: String,
    /// The thread it is made in. A run's is always its own thread.
    pub thread: Option<ThreadId>,
    /// The project it belongs to. Without one, that of the thread. A run's is always its
    /// thread's.
    pub project: Option<ProjectId>,
}

/// What to list; every field that is set narrows the list.
#[derive(Clone, Debug, Default)]
pub struct ArtifactFilter {
    /// Only those made in this thread.
    pub thread: Option<ThreadId>,
    /// Only those of this project.
    pub project: Option<ProjectId>,
    /// Only those in this folder.
    pub folder: Option<ArtifactFolderId>,
    /// Only those in no folder.
    pub unfiled: bool,
    /// Only the pinned, or only the rest.
    pub pinned: Option<bool>,
    /// Only this kind.
    pub kind: Option<ArtifactKind>,
    /// Only those whose title has these words in it, in any case.
    pub query: Option<String>,
}

/// The SQL condition "the actor sees artifact `alias`", with `thread` the placeholder of the
/// run's thread, null for the person. Constants only: it is the one definition of seeing an
/// artifact.
pub(crate) fn artifact_visible_sql(alias: &str, thread: &str) -> String {
    format!(
        "({thread}::text IS NULL OR {alias}.thread_id = {thread} \
          OR ({alias}.project_id IS NOT NULL AND {alias}.project_id = \
              (SELECT tp.project_id FROM thread_projects tp WHERE tp.thread_id = {thread})))"
    )
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    seq: i64,
    kind: String,
    title: String,
    folder_id: Option<String>,
    pinned: bool,
    thread_id: Option<String>,
    project_id: Option<String>,
    created_by_agent: Option<String>,
    latest: i32,
    visibility: String,
    has_password: bool,
    created_at: String,
    updated_at: String,
}

impl Row {
    fn into_artifact(self) -> Result<Artifact, StoreError> {
        // No agent means the owner.
        let created_by = match self.created_by_agent {
            Some(agent) => ArtifactAuthor::Agent(AgentId::new(agent)),
            None => ArtifactAuthor::Owner,
        };
        Ok(Artifact {
            kind: ArtifactKind::parse(&self.kind).ok_or(StoreError::InvalidWorkspace(
                "a stored artifact has an unknown kind",
            ))?,
            id: ArtifactId::new(self.id),
            seq: self.seq,
            title: self.title,
            folder: self.folder_id.map(ArtifactFolderId::new),
            pinned: self.pinned,
            thread: self.thread_id.map(ThreadId::new),
            project: self.project_id.map(ProjectId::new),
            created_by,
            version: self.latest,
            visibility: ArtifactVisibility::parse(&self.visibility).ok_or(
                StoreError::InvalidWorkspace("a stored artifact has an unknown visibility"),
            )?,
            has_password: self.has_password,
            created_at: self.created_at,
            updated_at: self.updated_at,
        })
    }
}

pub(crate) const ARTIFACT_COLUMNS: &str = concat!(
    "a.id, a.seq, a.kind, a.title, a.folder_id, a.pinned, a.thread_id, a.project_id, \
     a.created_by_agent, a.latest, \
     a.visibility, (a.password_hash IS NOT NULL) AS has_password, ",
    iso!("a.created_at"),
    " AS created_at, ",
    iso!("a.updated_at"),
    " AS updated_at"
);

#[derive(sqlx::FromRow)]
struct VersionRow {
    artifact_id: String,
    version: i32,
    content: String,
    tweaks: Option<String>,
    author_kind: String,
    author_id: Option<String>,
    created_at: String,
}

pub(crate) const VERSION_COLUMNS: &str = concat!(
    "v.artifact_id, v.version, v.content, v.tweaks, v.author_kind, v.author_id, ",
    iso!("v.created_at"),
    " AS created_at"
);

impl VersionRow {
    pub(crate) fn into_version(self) -> Result<ArtifactVersion, StoreError> {
        Ok(ArtifactVersion {
            author: ArtifactAuthor::from_parts(&self.author_kind, self.author_id)?,
            artifact: ArtifactId::new(self.artifact_id),
            version: self.version,
            content: self.content,
            tweaks: self.tweaks,
            created_at: self.created_at,
        })
    }
}

pub(crate) fn clean_title(title: &str) -> Result<String, StoreError> {
    const WHY: &str = "an artifact's title is 1 to 120 characters";
    let title = clean(title, MAX_ARTIFACT_TITLE_CHARS, WHY)?;
    if title.is_empty() || title.contains('\n') {
        return Err(StoreError::InvalidWorkspace(WHY));
    }
    Ok(title)
}

/// The content as it may be stored: not empty, not over the kind's ceiling.
pub(crate) fn checked_content(kind: ArtifactKind, content: &str) -> Result<(), StoreError> {
    if content.trim().is_empty() {
        return Err(StoreError::InvalidWorkspace("an artifact has no content"));
    }
    if content.chars().count() > kind.max_chars() {
        return Err(StoreError::InvalidWorkspace("the artifact is too large"));
    }
    Ok(())
}

/// The metadata a version of `kind` carries besides its content.
pub(crate) fn tweaks_of(kind: ArtifactKind, content: &str) -> Option<String> {
    (kind == ArtifactKind::React)
        .then(|| declared_tweaks(content))
        .flatten()
}
