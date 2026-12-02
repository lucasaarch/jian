//! The ids a token can act as.

use super::TokenKind;

macro_rules! subject_id {
    ($($(#[$doc:meta])+ $name:ident),+ $(,)?) => {$(
        $(#[$doc])+
        #[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub struct $name(String);

        impl $name {
            /// Wraps an id as the store wrote it. Any text is fine here: an id is only ever
            /// bound as a parameter, and one that names nothing finds nothing.
            pub fn new(id: impl Into<String>) -> Self {
                Self(id.into())
            }

            /// The id as text.
            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl ::std::fmt::Display for $name {
            fn fmt(&self, out: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
                out.write_str(&self.0)
            }
        }
    )+};
}
pub(crate) use subject_id;

subject_id! {
    /// A machine of a tenant: a computer running Jian Remote.
    MachineId,
    /// A phone of a tenant.
    DeviceId,
}

/// What a token acts as inside its tenant.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Subject {
    /// The owner, by the owner token.
    Owner,
    /// The owner, by a session the control plane asked for.
    Session,
    /// One machine.
    Machine(MachineId),
    /// One phone.
    Device(DeviceId),
}

impl Subject {
    /// The kind of token that acts as this subject.
    pub fn kind(&self) -> TokenKind {
        match self {
            Self::Owner => TokenKind::Owner,
            Self::Session => TokenKind::Session,
            Self::Machine(_) => TokenKind::Machine,
            Self::Device(_) => TokenKind::Device,
        }
    }

    pub(crate) fn from_row(kind: TokenKind, id: String) -> Option<Self> {
        match kind {
            TokenKind::Owner => (id == OWNER_SUBJECT).then_some(Self::Owner),
            TokenKind::Machine => Some(Self::Machine(MachineId(id))),
            TokenKind::Device => Some(Self::Device(DeviceId(id))),
            TokenKind::Session => (id == OWNER_SUBJECT).then_some(Self::Session),
        }
    }
}

/// The `subject_id` of an owner token and of a session, which act as no row of the tenant's.
pub(crate) const OWNER_SUBJECT: &str = "owner";

/// The home's owner, as the columns that still name who wrote something (`created_by`, a
/// message's `author_account`) record them until those columns are dropped. A home has one
/// person, so this is the only value they are written with.
pub const LOCAL_OWNER: &str = "jian_local_owner";
