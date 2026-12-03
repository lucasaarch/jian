//! Chat channel accounts. A chat's thread is a thread of kind
//! `channel`.
//!
//! An account belongs to one agent, and a person sees it when they see the agent. The session's
//! keys are not in these rows: they are in the vault under [`channel_secret_owner`]. Who writes
//! to an account is a person of the agent, or a stranger ([`crate::people`]); the old
//! `channel_contacts` table is no longer read or written.

mod accounts;
mod owner_codes;
mod threads;

pub use owner_codes::{OwnerCode, is_owner_code};

use crate::StoreError;
use crate::agents::AgentId;
use crate::secrets::Secret;
use crate::tokens::subject_id;

subject_id! {
    /// A channel account of a tenant.
    ChannelAccountId,
}

/// Where the account stands, as the person is told it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChannelStatus {
    /// New, or brought from the old Jian, whose session cannot be carried over: pair it.
    NeedsPairing,
    /// Waiting for the code to be scanned or typed.
    Pairing,
    /// Linked and receiving.
    Connected,
    /// Stopped on purpose; the session is kept.
    Disconnected,
    /// The provider ended the session. Pair again.
    LoggedOut,
}

impl ChannelStatus {
    /// The text stored and shown.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NeedsPairing => "needs_pairing",
            Self::Pairing => "pairing",
            Self::Connected => "connected",
            Self::Disconnected => "disconnected",
            Self::LoggedOut => "logged_out",
        }
    }

    fn parse(text: &str) -> Self {
        match text {
            "pairing" => Self::Pairing,
            "connected" => Self::Connected,
            "disconnected" => Self::Disconnected,
            "logged_out" => Self::LoggedOut,
            _ => Self::NeedsPairing,
        }
    }
}

/// One channel account.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChannelAccount {
    /// Its id.
    pub id: ChannelAccountId,
    /// The agent whose number it is.
    pub agent: AgentId,
    /// The channel's registered name.
    pub provider: String,
    /// Where it stands.
    pub status: ChannelStatus,
    /// The account's own id on the provider, once paired.
    pub provider_address: Option<String>,
    /// The agent's owner as the provider names them.
    pub owner_address: Option<String>,
}

/// An account of the old Jian, as far as it can come over: no session but a bot
/// token, and who may talk and which conversation each chat was.
#[derive(Debug)]
pub struct LegacyChannelAccount {
    /// The old account's id.
    pub legacy_id: String,
    /// The agent it becomes the number of.
    pub agent: AgentId,
    /// The provider's name.
    pub provider: String,
    /// The owner's address, when the old one knew it.
    pub owner_address: Option<String>,
    /// People who were approved: address and name.
    pub approved: Vec<(String, Option<String>)>,
    /// A bot's token, opened from the old vault. It is put in the new account's session
    /// only when the account is made by this call, so a later run never brings back a token the
    /// person has since replaced or wiped.
    pub token: Option<Secret>,
}

/// The vault owner of one key of an account's session.
#[must_use]
pub fn channel_secret_owner(id: &ChannelAccountId, key: &str) -> String {
    format!("channel:{id}:{key}")
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    agent_id: String,
    provider: String,
    status: String,
    provider_address: Option<String>,
    owner_address: Option<String>,
}

const COLUMNS: &str = "id, agent_id, provider, status, provider_address, owner_address";

impl Row {
    fn account(self) -> ChannelAccount {
        ChannelAccount {
            id: ChannelAccountId::new(self.id),
            agent: AgentId::new(self.agent_id),
            provider: self.provider,
            status: ChannelStatus::parse(&self.status),
            provider_address: self.provider_address,
            owner_address: self.owner_address,
        }
    }
}

fn unique_or(action: &'static str) -> impl FnOnce(sqlx::Error) -> StoreError {
    move |source| {
        let unique = source
            .as_database_error()
            .and_then(sqlx::error::DatabaseError::code)
            .is_some_and(|code| code == "23505");
        if unique {
            StoreError::Conflict("that agent already has an account on this provider")
        } else {
            StoreError::query(action)(source)
        }
    }
}
