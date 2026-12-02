//! People: what an agent knows about someone, whichever channel they come by.
//!
//! A person is a profile of KNOWLEDGE, not of access. It names someone, says how the agent
//! treats them ([`PersonRole`]) and lists their identities: a number, a chat, an account in
//! Jian. One address is one person of an agent, so a message from any
//! of them finds the same person ([`Database::resolve_sender`]).
//!
//! A person belongs to ONE agent, never to the home: another agent and another tenant see
//! nothing of it, and knowing someone never gives them access. Who may read or change the people
//! of an agent is decided where the agent is (the routes check it; the runtime acts as the
//! agent), as for memories. Notes about a person are the agent's memories
//! ([`people_notes`](crate::people::notes)); a new identity for a person that exists is a request
//! the creator confirms ([`identity_links`](crate::identity_links)).

pub(crate) mod notes;

pub(crate) use profiles::insert_identity;
mod profiles;
mod resolve;

use std::collections::HashMap;

use crate::tokens::subject_id;
use crate::{AgentId, StoreError};

subject_id! {
    /// A person known to an agent.
    PersonId,
}

/// Whether `name` is shaped like a channel an identity can be on: a registered chat channel or
/// `jian`, the panel. Which channels exist is the gateway's registry, not the store's.
#[must_use]
pub fn is_identity_channel(name: &str) -> bool {
    (1..=32).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}
/// The longest name, in characters.
pub const MAX_PERSON_NAME: usize = 100;
/// How many people a search returns at most.
pub const MAX_PEOPLE_FOUND: i64 = 50;

/// How the agent treats a person.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PersonRole {
    /// The agent's own creator. Exactly one per agent; it cannot be made, changed or removed.
    Creator,
    /// Someone the agent talks to.
    Known,
    /// Someone the agent never answers.
    Blocked,
}

impl PersonRole {
    /// The stored word.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Creator => "creator",
            Self::Known => "known",
            Self::Blocked => "blocked",
        }
    }

    /// The role written as [`as_str`](Self::as_str) says it.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        [Self::Creator, Self::Known, Self::Blocked]
            .into_iter()
            .find(|role| role.as_str() == text)
    }
}

/// One way to reach a person.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Identity {
    /// A registered channel's name, or `jian`.
    pub channel: String,
    /// The provider's id for them; for `jian`, `owner`.
    pub address: String,
    /// The name the channel showed, when known.
    pub display_name: Option<String>,
}

impl Identity {
    /// An identity with no name.
    #[must_use]
    pub fn new(channel: &str, address: &str) -> Self {
        Self {
            channel: channel.to_owned(),
            address: address.trim().to_owned(),
            display_name: None,
        }
    }

    pub(crate) fn check(&self) -> Result<(), StoreError> {
        if !is_identity_channel(&self.channel) {
            return Err(StoreError::InvalidWorkspace(
                "an identity's channel is a name of 1 to 32 lowercase letters, digits or _",
            ));
        }
        if self.address.is_empty() || self.address.len() > 200 {
            return Err(StoreError::InvalidWorkspace(
                "an identity's address is 1 to 200 characters",
            ));
        }
        Ok(())
    }
}

/// A person of an agent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Person {
    /// Its id.
    pub id: PersonId,
    /// The agent that knows them.
    pub agent: AgentId,
    /// What the agent calls them.
    pub name: String,
    /// How the agent treats them.
    pub role: PersonRole,
    /// How to reach them, oldest first.
    pub identities: Vec<Identity>,
}

/// Who wrote, as the agent sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Sender {
    /// A person of the agent.
    Person(Person),
    /// Nobody the agent knows.
    Unknown,
}

#[derive(sqlx::FromRow)]
struct PersonRow {
    id: String,
    agent_id: String,
    name: String,
    role: String,
}

#[derive(sqlx::FromRow)]
struct IdentityRow {
    person_id: String,
    channel: String,
    address: String,
    display_name: Option<String>,
}

const PERSON_COLUMNS: &str = "id, agent_id, name, role";

pub(crate) fn clean_name(name: &str) -> Result<String, StoreError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_PERSON_NAME {
        return Err(StoreError::InvalidWorkspace(
            "a person's name is 1 to 100 characters",
        ));
    }
    Ok(name.to_owned())
}

/// The identity an insert refused is another person's: a conflict, not a failure.
pub(crate) fn taken_or(action: &'static str) -> impl FnOnce(sqlx::Error) -> StoreError {
    move |source| {
        let unique = source
            .as_database_error()
            .and_then(sqlx::error::DatabaseError::code)
            .is_some_and(|code| code == "23505");
        if unique {
            StoreError::Conflict("that identity already belongs to a person of this agent")
        } else {
            StoreError::query(action)(source)
        }
    }
}

/// Fills in the identities of `rows`, in one read.
async fn with_identities(
    tx: &mut sqlx::PgConnection,
    rows: Vec<PersonRow>,
) -> Result<Vec<Person>, StoreError> {
    let ids: Vec<&str> = rows.iter().map(|row| row.id.as_str()).collect();
    let found: Vec<IdentityRow> = sqlx::query_as(
        "SELECT person_id, channel, address, display_name FROM person_identities \
         WHERE person_id = ANY($1) ORDER BY created_at, channel, address",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(StoreError::query("read the identities of people"))?;
    let mut by_person: HashMap<String, Vec<Identity>> = HashMap::new();
    for row in found {
        by_person.entry(row.person_id).or_default().push(Identity {
            channel: row.channel,
            address: row.address,
            display_name: row.display_name,
        });
    }
    rows.into_iter()
        .map(|row| {
            Ok(Person {
                role: PersonRole::parse(&row.role)
                    .ok_or(StoreError::InvalidWorkspace("a stored person has no role"))?,
                identities: by_person.remove(&row.id).unwrap_or_default(),
                id: PersonId::new(row.id),
                agent: AgentId::new(row.agent_id),
                name: row.name,
            })
        })
        .collect()
}
