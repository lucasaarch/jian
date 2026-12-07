//! Workspace skill operations shared by the panel and the agent.

use jian_protocol::client::{DeltaPayload, Topic};
use jian_protocol::skills::{SkillGone, SkillSummary, SkillView};
use jian_skills::{Catalog, SkillError, parse_skill};
use jian_store::{AgentId, Database, Skill, SkillDraft, SkillSource, StoreError, TenantCtx};

use super::{summary, view};
use crate::events::bus::EventBus;

#[derive(Debug, thiserror::Error)]
pub(super) enum LibraryError {
    #[error(transparent)]
    Text(#[from] SkillError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("no such skill")]
    Missing,
    #[error("a built-in skill ships with Jian and cannot be changed or deleted")]
    Builtin,
    #[error("a built-in skill ships with Jian and cannot be turned off")]
    BuiltinAvailability,
    #[error("the installed plugin manages this skill; its name is outside the skill library")]
    Plugin,
    #[error("a skill's name cannot change: use the same name in the file")]
    Renamed,
}

pub(super) struct Library<'a> {
    pub(super) db: &'a Database,
    pub(super) ctx: &'a TenantCtx,
    pub(super) catalog: &'a Catalog,
    pub(super) events: &'a dyn EventBus,
}

impl Library<'_> {
    pub(super) async fn list(&self) -> Result<Vec<SkillSummary>, LibraryError> {
        let library = self.db.list_skills(self.ctx).await?;
        let off = self.db.skills_off(self.ctx).await?;
        Ok(library
            .iter()
            .filter(|skill| !self.catalog.is_builtin(&skill.name))
            .map(|skill| summary(skill, &off))
            .collect())
    }

    pub(super) async fn get(&self, name: &str) -> Result<SkillView, LibraryError> {
        self.editable(name)?;
        let skill = self.found(name).await?;
        let off = self.db.skills_off(self.ctx).await?;
        Ok(view(&skill, &off))
    }

    pub(super) async fn create(
        &self,
        markdown: &str,
        agent: Option<&AgentId>,
    ) -> Result<SkillView, LibraryError> {
        let (name, text) = parse_skill(markdown, None)?;
        self.catalog.check_name(&name)?;
        let draft = SkillDraft {
            name,
            text,
            source: SkillSource::User,
        };
        let skill = match agent {
            Some(agent) => {
                self.db
                    .create_skill_by_agent(self.ctx, &draft, agent)
                    .await?
            }
            None => self.db.create_skill(self.ctx, &draft).await?,
        };
        self.written(&skill).await
    }

    pub(super) async fn edit(
        &self,
        name: &str,
        markdown: &str,
        expected_version: Option<i64>,
    ) -> Result<SkillView, LibraryError> {
        self.editable(name)?;
        let (said, text) = parse_skill(markdown, Some(name))?;
        if said != name {
            return Err(LibraryError::Renamed);
        }
        let skill = self
            .db
            .update_skill(self.ctx, name, &text, None, expected_version)
            .await?
            .ok_or(LibraryError::Missing)?;
        self.written(&skill).await
    }

    pub(super) async fn switch(
        &self,
        name: &str,
        available: bool,
    ) -> Result<SkillSummary, LibraryError> {
        if self.catalog.is_builtin(name) {
            return Err(LibraryError::BuiltinAvailability);
        }
        self.editable(name)?;
        if !self
            .db
            .switch_skill(self.ctx, name, false, available)
            .await?
        {
            return Err(LibraryError::Missing);
        }
        let skill = self.found(name).await?;
        let off = self.db.skills_off(self.ctx).await?;
        let summary = summary(&skill, &off);
        self.announce(summary.clone()).await;
        Ok(summary)
    }

    pub(super) async fn delete(&self, name: &str) -> Result<SkillGone, LibraryError> {
        self.editable(name)?;
        if !self.db.delete_skill(self.ctx, name).await? {
            return Err(LibraryError::Missing);
        }
        let gone = SkillGone {
            name: name.to_owned(),
        };
        self.events
            .publish(
                self.ctx.id(),
                Topic::Skills,
                DeltaPayload::SkillDeleted(gone.clone()),
            )
            .await;
        Ok(gone)
    }

    pub(super) async fn written(&self, skill: &Skill) -> Result<SkillView, LibraryError> {
        let off = self.db.skills_off(self.ctx).await?;
        let view = view(skill, &off);
        self.announce(view.summary.clone()).await;
        Ok(view)
    }

    fn editable(&self, name: &str) -> Result<(), LibraryError> {
        if self.catalog.is_builtin(name) {
            return Err(LibraryError::Builtin);
        }
        // Library names cannot contain a colon; the runtime reserves it for plugin skills.
        if name.contains(':') {
            return Err(LibraryError::Plugin);
        }
        Ok(())
    }

    async fn found(&self, name: &str) -> Result<Skill, LibraryError> {
        self.db
            .skill(self.ctx, name)
            .await?
            .ok_or(LibraryError::Missing)
    }

    async fn announce(&self, skill: SkillSummary) {
        self.events
            .publish(
                self.ctx.id(),
                Topic::Skills,
                DeltaPayload::SkillUpdated(skill),
            )
            .await;
    }
}
