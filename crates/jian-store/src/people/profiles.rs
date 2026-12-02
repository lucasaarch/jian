//! Creating, finding, changing and deleting people and their identities.

use crate::tokens::random_id;
use crate::{AgentId, Database, StoreError, TenantCtx};

use super::{
    Identity, MAX_PEOPLE_FOUND, PERSON_COLUMNS, Person, PersonId, PersonRole, PersonRow,
    clean_name, taken_or, with_identities,
};

impl Database {
    /// Makes a person of `agent` with these identities, none of which may belong to another
    /// person (a conflict). Nobody has to have written first. `role` is `known` or `blocked`.
    pub async fn create_person(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        name: &str,
        role: PersonRole,
        identities: &[Identity],
        by: &str,
    ) -> Result<Person, StoreError> {
        const ACTION: &str = "make a person";
        if role == PersonRole::Creator {
            return Err(StoreError::InvalidWorkspace(
                "the creator is the agent's own, not made",
            ));
        }
        let name = clean_name(name)?;
        for identity in identities {
            identity.check()?;
        }
        let id = random_id("per_")?;
        let mut tx = self.begin(ctx).await?;
        let row: PersonRow = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "INSERT INTO people (id, agent_id, name, role, created_by) \
             SELECT $1, id, $3, $4, $5 FROM agents WHERE id = $2 AND archived_at IS NULL \
             RETURNING {PERSON_COLUMNS}"
        )))
        .bind(&id)
        .bind(agent.as_str())
        .bind(&name)
        .bind(role.as_str())
        .bind(by)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?
        .ok_or(StoreError::InvalidWorkspace("no such agent"))?;
        for identity in identities {
            insert_identity(&mut tx, agent, &id, identity).await?;
        }
        let person = with_identities(&mut tx, vec![row]).await?.remove(0);
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(person)
    }

    /// One person of the agent, or `None`.
    pub async fn person(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        id: &PersonId,
    ) -> Result<Option<Person>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<PersonRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT {PERSON_COLUMNS} FROM people WHERE agent_id = $1 AND id = $2"
        )))
        .bind(agent.as_str())
        .bind(id.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read a person"))?;
        match row {
            Some(row) => Ok(with_identities(&mut tx, vec![row]).await?.pop()),
            None => Ok(None),
        }
    }

    /// The people of an agent, oldest first (the creator is made first when it is missing).
    pub async fn people_of(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
    ) -> Result<Vec<Person>, StoreError> {
        self.ensure_creator(ctx, agent).await?;
        self.search_people(ctx, agent, None).await
    }

    /// People whose name contains `query`, or who have an identity whose address does (case
    /// does not matter); everyone without a query. At most 50.
    pub async fn search_people(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        query: Option<&str>,
    ) -> Result<Vec<Person>, StoreError> {
        let needle = query.map(|q| format!("%{}%", escape_like(q.trim())));
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<PersonRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT {PERSON_COLUMNS} FROM people p WHERE agent_id = $1 AND ($2::text IS NULL \
             OR name ILIKE $2 OR EXISTS (SELECT 1 FROM person_identities i WHERE \
             i.person_id = p.id AND i.address ILIKE $2)) ORDER BY seq LIMIT {MAX_PEOPLE_FOUND}"
        )))
        .bind(agent.as_str())
        .bind(needle)
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("search people"))?;
        with_identities(&mut tx, rows).await
    }

    /// Renames a person and/or changes whether they are `known` or `blocked`. The creator
    /// cannot be changed. `None` when the agent has no such person.
    pub async fn update_person(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        id: &PersonId,
        name: Option<&str>,
        role: Option<PersonRole>,
    ) -> Result<Option<Person>, StoreError> {
        const ACTION: &str = "change a person";
        if role == Some(PersonRole::Creator) {
            return Err(StoreError::InvalidWorkspace(
                "the creator is the agent's own, not assigned",
            ));
        }
        let name = name.map(clean_name).transpose()?;
        let mut tx = self.begin(ctx).await?;
        let found: Option<(String,)> = sqlx::query_as(
            "UPDATE people SET name = COALESCE($3, name), role = COALESCE($4, role), \
             updated_at = now() WHERE agent_id = $1 AND id = $2 AND role <> 'creator' RETURNING id",
        )
        .bind(agent.as_str())
        .bind(id.as_str())
        .bind(name)
        .bind(role.map(PersonRole::as_str))
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        match found {
            Some(_) => self.person(ctx, agent, id).await,
            None => Ok(None),
        }
    }

    /// Removes a person, their identities, notes' links and pending requests (the notes stay as
    /// memories). `false` for the creator or a person the agent does not have.
    pub async fn delete_person(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        id: &PersonId,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "remove a person";
        let mut tx = self.begin(ctx).await?;
        let done =
            sqlx::query("DELETE FROM people WHERE agent_id = $1 AND id = $2 AND role <> 'creator'")
                .bind(agent.as_str())
                .bind(id.as_str())
                .execute(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(done.rows_affected() > 0)
    }

    /// Gives a person one more identity, at once. This is for whoever manages the agent and for
    /// the creator's confirmation: the agent itself asks through
    /// [`request_identity_link`](Database::request_identity_link). A conflict when another
    /// person has it. `false` when the agent has no such person.
    pub async fn add_identity(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        person: &PersonId,
        identity: &Identity,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "add an identity";
        identity.check()?;
        let mut tx = self.begin(ctx).await?;
        let there: Option<i32> =
            sqlx::query_scalar("SELECT 1 FROM people WHERE agent_id = $1 AND id = $2")
                .bind(agent.as_str())
                .bind(person.as_str())
                .fetch_optional(&mut *tx)
                .await
                .map_err(StoreError::query(ACTION))?;
        if there.is_none() {
            return Ok(false);
        }
        insert_identity(&mut tx, agent, person.as_str(), identity).await?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(true)
    }

    /// Takes an identity off a person. `false` when they did not have it.
    pub async fn remove_identity(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
        person: &PersonId,
        channel: &str,
        address: &str,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "remove an identity";
        let mut tx = self.begin(ctx).await?;
        let done = sqlx::query(
            "DELETE FROM person_identities WHERE agent_id = $1 AND person_id = $2 \
             AND channel = $3 AND address = $4",
        )
        .bind(agent.as_str())
        .bind(person.as_str())
        .bind(channel)
        .bind(address.trim())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(done.rows_affected() > 0)
    }
}

pub(crate) async fn insert_identity(
    tx: &mut sqlx::PgConnection,
    agent: &AgentId,
    person: &str,
    identity: &Identity,
) -> Result<(), StoreError> {
    sqlx::query(
        "INSERT INTO person_identities (agent_id, channel, address, person_id, display_name) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(agent.as_str())
    .bind(&identity.channel)
    .bind(&identity.address)
    .bind(person)
    .bind(&identity.display_name)
    .execute(&mut *tx)
    .await
    .map_err(taken_or("add an identity"))?;
    Ok(())
}

/// `text` with the characters `LIKE` reads as patterns made plain.
fn escape_like(text: &str) -> String {
    text.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}
