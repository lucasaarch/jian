//! A tenant's agents.
//!
//! An agent belongs to the home, and whoever is signed in to the home sees, uses and changes
//! every one of them. `created_by` only says who made it.

use jian_core::AgentRole;
use sqlx::AssertSqlSafe;

use crate::machines::{MAX_PAGE, Page, iso};
use crate::tokens::{AccountId, random_id, subject_id};
use crate::{Database, StoreError, TenantCtx};

subject_id! {
    /// An agent of a tenant.
    AgentId,
}

/// The most characters of an agent's name.
pub const MAX_AGENT_NAME_CHARS: usize = 80;
/// The most characters of an agent's description.
pub const MAX_AGENT_DESCRIPTION_CHARS: usize = 500;
/// The most characters of an agent's instructions.
pub const MAX_AGENT_INSTRUCTIONS_CHARS: usize = 20_000;
/// The most bytes of an agent's avatar (an address or a small data URL). The panels encode a
/// picture to fit exactly this.
pub const MAX_AGENT_AVATAR_BYTES: usize = 100_000;
/// A page of agents ends at the one that reaches this many bytes of text and pictures, so a page
/// is at most this and one agent. The cursor gives the rest.
const AGENTS_PAGE_BYTES: i64 = 1024 * 1024;

/// One agent as stored.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Agent {
    /// The agent's id.
    pub id: AgentId,
    /// Where it sits in the tenant's list: a number that only grows, used as the page cursor.
    pub seq: i64,
    /// What it is called.
    pub name: String,
    /// What it is for, in a line or two; what other people see.
    pub description: String,
    /// What it was made to be. It never changes; `None` for one made without a role.
    pub role: Option<AgentRole>,
    /// What is asked of it, over its role.
    pub instructions: String,
    /// A picture, as an address or a small data URL, or a bot the panel draws (`bot:…`).
    pub avatar: Option<String>,
    /// The account that made it.
    pub created_by: AccountId,
    /// When it was made, UTC ISO 8601.
    pub created_at: String,
    /// When it last changed, UTC ISO 8601.
    pub updated_at: String,
    /// It was put away: not listed and not offered for new threads; its old threads stay.
    pub archived: bool,
}

/// An agent to make.
#[derive(Clone, Debug)]
pub struct NewAgent {
    /// What it is called.
    pub name: String,
    /// What it is for.
    pub description: String,
    /// What it is made to be, for good.
    pub role: Option<AgentRole>,
    /// What is asked of it, over its role.
    pub instructions: String,
    /// A picture.
    pub avatar: Option<String>,
}

/// What to change of an agent; what is `None` stays. Its role is not here: it cannot change.
#[derive(Clone, Debug, Default)]
pub struct AgentPatch {
    /// A new name.
    pub name: Option<String>,
    /// A new description.
    pub description: Option<String>,
    /// New instructions.
    pub instructions: Option<String>,
    /// A new picture; `Some(None)` removes it.
    pub avatar: Option<Option<String>>,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    seq: i64,
    name: String,
    description: String,
    role: Option<String>,
    instructions: String,
    avatar: Option<String>,
    created_by: String,
    created_at: String,
    updated_at: String,
    archived: bool,
}

/// A listed row, with how many agents were left to list from it on, its page included.
#[derive(sqlx::FromRow)]
struct Listed {
    #[sqlx(flatten)]
    row: Row,
    found: i64,
}

impl TryFrom<Row> for Agent {
    type Error = StoreError;

    fn try_from(row: Row) -> Result<Self, StoreError> {
        Ok(Self {
            role: row
                .role
                .map(|role| {
                    AgentRole::parse(&role).ok_or(StoreError::InvalidWorkspace(
                        "a stored agent has an unknown role",
                    ))
                })
                .transpose()?,
            id: AgentId::new(row.id),
            seq: row.seq,
            name: row.name,
            description: row.description,
            instructions: row.instructions,
            avatar: row.avatar,
            created_by: AccountId::new(row.created_by),
            created_at: row.created_at,
            updated_at: row.updated_at,
            archived: row.archived,
        })
    }
}

pub(crate) const AGENT_COLUMNS: &str = concat!(
    "a.id, a.seq, a.name, a.description, a.role, a.instructions, a.avatar, a.created_by, ",
    iso!("a.created_at"),
    " AS created_at, ",
    iso!("a.updated_at"),
    " AS updated_at, a.archived_at IS NOT NULL AS archived"
);

pub(crate) fn clean(text: &str, max: usize, what: &'static str) -> Result<String, StoreError> {
    let text = text.trim();
    if text.chars().count() > max
        || text
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err(StoreError::InvalidWorkspace(what));
    }
    Ok(text.to_owned())
}

fn clean_name(name: &str) -> Result<String, StoreError> {
    let name = clean(
        name,
        MAX_AGENT_NAME_CHARS,
        "an agent's name is 1 to 80 characters",
    )?;
    if name.is_empty() || name.contains('\n') || name.matches(' ').count() > 1 {
        return Err(StoreError::InvalidWorkspace(
            "an agent's name is 1 to 80 characters and may contain at most one space",
        ));
    }
    Ok(name)
}

fn clean_avatar(avatar: Option<String>) -> Result<Option<String>, StoreError> {
    let avatar = avatar
        .map(|a| a.trim().to_owned())
        .filter(|a| !a.is_empty());
    match avatar {
        Some(a) if a.len() > MAX_AGENT_AVATAR_BYTES => {
            Err(StoreError::InvalidWorkspace("the avatar is too large"))
        }
        Some(a) if !a.starts_with("bot:") => Err(StoreError::InvalidWorkspace(
            "an agent's avatar is a bot, and not a picture",
        )),
        other => Ok(other),
    }
}

impl Database {
    /// Makes an agent, made by `creator`.
    pub async fn create_agent(
        &self,
        ctx: &TenantCtx,
        creator: &AccountId,
        new: &NewAgent,
    ) -> Result<Agent, StoreError> {
        const ACTION: &str = "create an agent";
        let name = clean_name(&new.name)?;
        let description = clean(
            &new.description,
            MAX_AGENT_DESCRIPTION_CHARS,
            "the description is too long",
        )?;
        let instructions = clean(
            &new.instructions,
            MAX_AGENT_INSTRUCTIONS_CHARS,
            "the instructions are too long",
        )?;
        let avatar = clean_avatar(new.avatar.clone())?;
        let id = random_id("agt_")?;
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            // `visibility` is read by nothing; it is filled only because its column has no default
            // until it is dropped.
            "INSERT INTO agents (id, name, description, role, instructions, avatar, visibility, created_by) \
             VALUES ($1, $2, $3, $4, $5, $6, 'workspace', $7)",
        )
        .bind(&id)
        .bind(&name)
        .bind(&description)
        .bind(new.role.map(AgentRole::as_str))
        .bind(&instructions)
        .bind(&avatar)
        .bind(creator.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.agent(ctx, &AgentId::new(id))
            .await?
            .ok_or(StoreError::Vanished)
    }

    /// One agent of the tenant, archived or not.
    pub async fn agent(&self, ctx: &TenantCtx, id: &AgentId) -> Result<Option<Agent>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {AGENT_COLUMNS} FROM agents a WHERE a.id = $1"
        )))
        .bind(id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read an agent"))?;
        row.map(Agent::try_from).transpose()
    }

    /// Whether the agent exists and is not archived: the question to ask before putting it in a
    /// thread.
    pub(crate) async fn live_agent(
        &self,
        ctx: &TenantCtx,
        id: &AgentId,
    ) -> Result<bool, StoreError> {
        Ok(self
            .agent(ctx, id)
            .await?
            .is_some_and(|agent| !agent.archived))
    }

    /// The tenant's agents, oldest first, after `after` (an [`Agent::seq`]) when
    /// given, at most `limit` of them (never more than [`MAX_PAGE`]), fewer when they are heavy.
    /// Archived ones are left out.
    pub async fn list_agents(
        &self,
        ctx: &TenantCtx,
        after: Option<i64>,
        limit: u32,
    ) -> Result<Page<Agent>, StoreError> {
        let limit = limit.clamp(1, MAX_PAGE);
        let mut tx = self.begin(ctx).await?;
        // `before` is the bytes of the page's agents ahead of this one: 0 on the first, so a page
        // is never empty while there are agents.
        let rows: Vec<Listed> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {AGENT_COLUMNS}, a.found FROM (\
               SELECT a.*, count(*) OVER () AS found, \
                      COALESCE(sum(octet_length(a.description) + octet_length(a.instructions) \
                                   + COALESCE(octet_length(a.avatar), 0)) \
                        OVER (ORDER BY a.seq ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) \
                        AS before \
               FROM agents a \
               WHERE a.seq > $1 AND a.archived_at IS NULL ORDER BY a.seq LIMIT $2\
             ) a WHERE a.before < $3 ORDER BY a.seq"
        )))
        .bind(after.unwrap_or(0))
        .bind(i64::from(limit))
        .bind(AGENTS_PAGE_BYTES)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list agents"))?;
        let next = rows
            .last()
            .filter(|last| last.found > rows.len() as i64)
            .map(|last| last.row.seq);
        let items = rows
            .into_iter()
            .map(|listed| Agent::try_from(listed.row))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Page { items, next })
    }

    /// Changes an agent. `None` when there is no such agent.
    pub async fn update_agent(
        &self,
        ctx: &TenantCtx,
        id: &AgentId,
        patch: &AgentPatch,
    ) -> Result<Option<Agent>, StoreError> {
        const ACTION: &str = "change an agent";
        if self.agent(ctx, id).await?.is_none() {
            return Ok(None);
        }
        let name = patch.name.as_deref().map(clean_name).transpose()?;
        let description = patch
            .description
            .as_deref()
            .map(|d| {
                clean(
                    d,
                    MAX_AGENT_DESCRIPTION_CHARS,
                    "the description is too long",
                )
            })
            .transpose()?;
        let instructions = patch
            .instructions
            .as_deref()
            .map(|i| {
                clean(
                    i,
                    MAX_AGENT_INSTRUCTIONS_CHARS,
                    "the instructions are too long",
                )
            })
            .transpose()?;
        let avatar = patch.avatar.clone().map(clean_avatar).transpose()?;
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE agents SET name = COALESCE($2, name), description = COALESCE($3, description), \
             instructions = COALESCE($4, instructions), \
             avatar = CASE WHEN $5 THEN $6 ELSE avatar END, updated_at = now() WHERE id = $1",
        )
        .bind(id.as_str())
        .bind(name)
        .bind(description)
        .bind(instructions)
        .bind(avatar.is_some())
        .bind(avatar.flatten())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.agent(ctx, id).await
    }

    /// Puts an agent away. `None` when there is no such agent. Putting away twice is not an
    /// error.
    pub async fn archive_agent(
        &self,
        ctx: &TenantCtx,
        id: &AgentId,
    ) -> Result<Option<Agent>, StoreError> {
        if self.agent(ctx, id).await?.is_none() {
            return Ok(None);
        }
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "UPDATE agents SET archived_at = COALESCE(archived_at, now()), updated_at = now() \
             WHERE id = $1",
        )
        .bind(id.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query("archive an agent"))?;
        tx.commit()
            .await
            .map_err(StoreError::query("archive an agent"))?;
        self.agent(ctx, id).await
    }
}
