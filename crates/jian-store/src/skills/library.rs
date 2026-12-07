//! The tenant's skill library: create, read, update, delete and versions.

use crate::machines::iso;
use crate::tokens::random_id;
use crate::{AgentId, Database, StoreError, TenantCtx};

use super::{
    MAX_LIBRARY_SKILLS, Old, Row, SKILL_COLUMNS, Skill, SkillDraft, SkillSource, SkillText,
    SkillVersion, by_name, source_columns, text_problem, valid_skill_name,
};

impl Database {
    /// Adds a skill to the library.
    ///
    /// [`StoreError::Conflict`] when the name is taken or the library is full: both are decided
    /// under a table lock, so two writers cannot pass the limit or take one name together.
    pub async fn create_skill(
        &self,
        ctx: &TenantCtx,
        draft: &SkillDraft,
    ) -> Result<Skill, StoreError> {
        self.create_skill_with_author(ctx, draft, None).await
    }

    /// Adds a skill authored by a live agent of this workspace and records its name.
    pub async fn create_skill_by_agent(
        &self,
        ctx: &TenantCtx,
        draft: &SkillDraft,
        agent: &AgentId,
    ) -> Result<Skill, StoreError> {
        self.create_skill_with_author(ctx, draft, Some(agent)).await
    }

    async fn create_skill_with_author(
        &self,
        ctx: &TenantCtx,
        draft: &SkillDraft,
        agent: Option<&AgentId>,
    ) -> Result<Skill, StoreError> {
        const ACTION: &str = "add a skill";
        if !valid_skill_name(&draft.name) {
            return Err(StoreError::InvalidWorkspace(
                "a skill's name is 1 to 64 lowercase letters, digits, hyphens or underscores",
            ));
        }
        if let Some(problem) = text_problem(&draft.text) {
            return Err(StoreError::InvalidWorkspace(problem));
        }
        let mut tx = self.begin(ctx).await?;
        sqlx::query("LOCK TABLE skills IN SHARE ROW EXCLUSIVE MODE")
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        let held: i64 = sqlx::query_scalar("SELECT count(*) FROM skills")
            .fetch_one(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        if usize::try_from(held).unwrap_or(usize::MAX) >= MAX_LIBRARY_SKILLS {
            return Err(StoreError::Conflict(
                "the skill library holds 60 skills already: remove one first",
            ));
        }
        if by_name(&mut tx, &draft.name).await?.is_some() {
            return Err(StoreError::Conflict("a skill with that name exists"));
        }
        let creator_agent_name = match agent {
            None => None,
            Some(agent) => Some(
                sqlx::query_scalar::<_, String>(
                    "SELECT name FROM agents WHERE id = $1 AND archived_at IS NULL",
                )
                .bind(agent.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?
                .ok_or(StoreError::Denied(
                    "only a live agent can create a workspace skill",
                ))?,
            ),
        };
        let (kind, spec) = source_columns(&draft.source);
        sqlx::query(
            "INSERT INTO skills (id, name, description, instructions, license, requires_tools, \
                source_kind, source_ref, creator_agent_name) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(random_id("skl_")?)
        .bind(&draft.name)
        .bind(&draft.text.description)
        .bind(&draft.text.instructions)
        .bind(&draft.text.license)
        .bind(&draft.text.requires_tools)
        .bind(kind)
        .bind(spec)
        .bind(creator_agent_name)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let skill = by_name(&mut tx, &draft.name).await?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        skill.ok_or(StoreError::Vanished)
    }

    /// One skill by name.
    pub async fn skill(&self, ctx: &TenantCtx, name: &str) -> Result<Option<Skill>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        by_name(&mut tx, name).await
    }

    /// Every skill of the library, in the order they were added (never more than
    /// [`MAX_LIBRARY_SKILLS`]).
    pub async fn list_skills(&self, ctx: &TenantCtx) -> Result<Vec<Skill>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT {SKILL_COLUMNS} FROM skills s ORDER BY s.seq"
        )))
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("list skills"))?;
        rows.into_iter().map(Skill::try_from).collect()
    }

    /// Replaces what a skill says (and, for a new import, where it came from), keeping the old
    /// text as a new version. `None` when there is no such skill;
    /// [`StoreError::VersionConflict`] when `expected_version` is given and is not the stored one.
    /// Saying what is already there changes nothing.
    pub async fn update_skill(
        &self,
        ctx: &TenantCtx,
        name: &str,
        text: &SkillText,
        source: Option<&SkillSource>,
        expected_version: Option<i64>,
    ) -> Result<Option<Skill>, StoreError> {
        const ACTION: &str = "update a skill";
        if let Some(problem) = text_problem(text) {
            return Err(StoreError::InvalidWorkspace(problem));
        }
        let mut tx = self.begin(ctx).await?;
        // Two writers of one skill take turns, so each version is kept once and in order.
        sqlx::query("SELECT id FROM skills WHERE name = $1 FOR UPDATE")
            .bind(name)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        let Some(held) = by_name(&mut tx, name).await? else {
            return Ok(None);
        };
        if let Some(expected) = expected_version
            && expected != held.version
        {
            return Err(StoreError::VersionConflict {
                current: held.version,
            });
        }
        let new_source = source.unwrap_or(&held.source);
        if *text == held.text && *new_source == held.source {
            return Ok(Some(held));
        }
        sqlx::query(
            "INSERT INTO skill_versions (skill_id, version, description, instructions, license, \
                requires_tools, authored_at) \
             SELECT id, version, description, instructions, license, requires_tools, \
                updated_at FROM skills WHERE id = $1",
        )
        .bind(held.id.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let (kind, spec) = source_columns(new_source);
        sqlx::query(
            "UPDATE skills SET description = $2, instructions = $3, license = $4, \
                requires_tools = $5, source_kind = $6, source_ref = $7, version = version + 1, updated_at = now() \
             WHERE id = $1",
        )
        .bind(held.id.as_str())
        .bind(&text.description)
        .bind(&text.instructions)
        .bind(&text.license)
        .bind(&text.requires_tools)
        .bind(kind)
        .bind(spec)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let skill = by_name(&mut tx, name).await?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(skill)
    }

    /// Deletes a skill, its versions and every agent's switch for it. `false` when there is no
    /// such skill.
    pub async fn delete_skill(&self, ctx: &TenantCtx, name: &str) -> Result<bool, StoreError> {
        const ACTION: &str = "delete a skill";
        let mut tx = self.begin(ctx).await?;
        let Some(held) = by_name(&mut tx, name).await? else {
            return Ok(false);
        };
        sqlx::query("DELETE FROM skills WHERE id = $1")
            .bind(held.id.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        // Another made later of the same name is not this one.
        sqlx::query("DELETE FROM skills_off WHERE name = $1")
            .bind(name)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(true)
    }

    /// What a skill said, newest first, the current text on top. `None` for no such skill.
    pub async fn skill_versions(
        &self,
        ctx: &TenantCtx,
        name: &str,
    ) -> Result<Option<Vec<SkillVersion>>, StoreError> {
        const ACTION: &str = "read a skill's versions";
        let mut tx = self.begin(ctx).await?;
        let Some(held) = by_name(&mut tx, name).await? else {
            return Ok(None);
        };
        let mut versions = vec![SkillVersion {
            version: held.version,
            text: held.text,
            authored_at: held.updated_at,
        }];
        let old: Vec<Old> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT version, description, instructions, license, requires_tools, {} \
             AS authored_at FROM skill_versions WHERE skill_id = $1 ORDER BY version DESC",
            iso!("authored_at")
        )))
        .bind(held.id.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        versions.extend(old.into_iter().map(|o| SkillVersion {
            version: o.version,
            text: SkillText {
                description: o.description,
                instructions: o.instructions,
                license: o.license,
                requires_tools: o.requires_tools,
            },
            authored_at: o.authored_at,
        }));
        Ok(Some(versions))
    }
}
