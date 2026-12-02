//! Finding the person behind a sender, and the creator.

use crate::channels::ChannelAccount;
use crate::tokens::random_id;
use crate::{AgentId, Database, StoreError, TenantCtx};

use super::{Person, PersonRow, Sender, with_identities};

impl Database {
    /// The agent's creator as a person, made on the first call: the home's owner, whose `jian`
    /// address is `owner`. Safe to call again and from two places at once.
    pub async fn ensure_creator(
        &self,
        ctx: &TenantCtx,
        agent: &AgentId,
    ) -> Result<Person, StoreError> {
        const ACTION: &str = "make an agent's creator a person";
        let mut tx = self.begin(ctx).await?;
        sqlx::query(
            "INSERT INTO people (id, agent_id, name, role, created_by) \
             SELECT $1, id, 'Creator', 'creator', 'owner' FROM agents WHERE id = $2 \
             ON CONFLICT DO NOTHING",
        )
        .bind(random_id("per_")?)
        .bind(agent.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        sqlx::query(
            "INSERT INTO person_identities (agent_id, channel, address, person_id) \
             SELECT a.id, 'jian', 'owner', p.id FROM agents a \
             JOIN people p ON p.agent_id = a.id AND p.role = 'creator' WHERE a.id = $1 \
             ON CONFLICT DO NOTHING",
        )
        .bind(agent.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        // The number a chat account names as its owner is the creator's too, so they can be told
        // there.
        sqlx::query(
            "INSERT INTO person_identities (agent_id, channel, address, person_id) \
             SELECT c.agent_id, c.provider, c.owner_address, p.id FROM channel_accounts c \
             JOIN people p ON p.agent_id = c.agent_id AND p.role = 'creator' \
             WHERE c.agent_id = $1 AND c.owner_address IS NOT NULL \
             ON CONFLICT DO NOTHING",
        )
        .bind(agent.as_str())
        .execute(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let row: Option<PersonRow> = sqlx::query_as(
            "SELECT id, agent_id, name, role FROM people WHERE agent_id = $1 AND role = 'creator'",
        )
        .bind(agent.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        let row = row.ok_or(StoreError::InvalidWorkspace("no such agent"))?;
        let person = with_identities(&mut tx, vec![row]).await?.remove(0);
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        Ok(person)
    }

    /// Who wrote to `account` from `address`: the person that has that identity, or
    /// [`Sender::Unknown`]. The one place that decides it. The address the account names as its
    /// owner is the agent's creator, so an account made with only that is recognised at once.
    pub async fn resolve_sender(
        &self,
        ctx: &TenantCtx,
        account: &ChannelAccount,
        address: &str,
    ) -> Result<Sender, StoreError> {
        const ACTION: &str = "resolve a sender";
        if account.owner_address.as_deref() == Some(address) {
            let creator = self.ensure_creator(ctx, &account.agent).await?;
            let mut tx = self.begin(ctx).await?;
            sqlx::query(
                "INSERT INTO person_identities (agent_id, channel, address, person_id) \
                 VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
            )
            .bind(account.agent.as_str())
            .bind(&account.provider)
            .bind(address)
            .bind(creator.id.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
            tx.commit().await.map_err(StoreError::query(ACTION))?;
        }
        let mut tx = self.begin(ctx).await?;
        let row: Option<PersonRow> = sqlx::query_as(
            "SELECT p.id, p.agent_id, p.name, p.role FROM people p \
             JOIN person_identities i ON i.person_id = p.id \
             WHERE i.agent_id = $1 AND i.channel = $2 AND i.address = $3",
        )
        .bind(account.agent.as_str())
        .bind(&account.provider)
        .bind(address)
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        match row {
            Some(row) => Ok(Sender::Person(
                with_identities(&mut tx, vec![row]).await?.remove(0),
            )),
            None => Ok(Sender::Unknown),
        }
    }
}
