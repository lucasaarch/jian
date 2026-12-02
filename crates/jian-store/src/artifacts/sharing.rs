//! The public link an artifact can be opened by from outside its home.
//!
//! # Visibility
//!
//! `owner` (the default: only the home's owner opens it) or `external` (anyone with the link, no
//! sign-in, with a password when one is set). An artifact is never given a password by itself:
//! `external` starts with none, and only `external` has one.
//!
//! Whoever sees the artifact changes this: the home's owner, and a run of the agent in the
//! artifact's own thread (or its project), which can already read and edit it.
//!
//! # The link
//!
//! On a server every artifact has a link from the moment it exists, in either visibility; a row
//! older than the column gets one the first time it is read for sharing. On a gateway for one
//! computer ([`Database::with_artifact_links`] off) there is none: the token is null and
//! `external` is refused. Whoever sees an artifact may copy its link, so the token is kept as an
//! envelope under the tenant's data key, bound to the artifact; a dump of the database holds none.
//! A new link (Change Link) is a new token, and the old one is a 404.
//!
//! # Where a link is found
//!
//! Whoever opens a link has no token and no home, so which home it belongs to is in
//! `platform.public_artifact_links`, by the SHA-256 of the token. The tenant's `artifacts.link_hash`
//! is the truth: a reader goes platform row, then tenant row, and the link opens only when both
//! say so. The two cannot be one transaction, so they are written platform first, and a failure
//! between them leaves a platform row that opens nothing. A token can only open an artifact of the
//! tenant its own row names.

mod owner;
mod public;

use jian_core::ArtifactKind;

use crate::artifacts::ArtifactId;
use crate::secrets::Secret;
use crate::tokens::TokenHash;
use crate::{StoreError, TenantCtx};

/// The length of a link's token in characters: 32 bytes in unpadded base64url.
pub const PUBLIC_TOKEN_LEN: usize = 43;

/// Who may open an artifact.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArtifactVisibility {
    /// Only the home's owner.
    Owner,
    /// Anyone with the link, signed in or not; with a password when it has one.
    External,
}

impl ArtifactVisibility {
    /// The name stored and sent over the wire.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::External => "external",
        }
    }

    /// The level named `text`, if any.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "owner" => Some(Self::Owner),
            "external" => Some(Self::External),
            _ => None,
        }
    }
}

/// How an artifact is shared, as the home's owner reads it.
#[derive(Debug)]
pub struct ArtifactShare {
    /// Who may open it.
    pub visibility: ArtifactVisibility,
    /// The link's token, which is the end of its address; `None` where there are no links.
    pub token: Option<Secret>,
    /// Whether the link asks for a password.
    pub has_password: bool,
}

/// A link that resolved to an artifact: the home it is in, and what the reader needs to
/// decide whether to open it.
#[derive(Debug)]
pub struct PublicLink {
    /// The home the artifact is in.
    pub tenant: TenantCtx,
    /// The artifact.
    pub artifact: ArtifactId,
    /// The hash of the link's token, which names the link in a pass.
    pub token: TokenHash,
    /// Who may open it.
    pub visibility: ArtifactVisibility,
    /// The scrypt hash of the password the link asks for, when it asks for one.
    pub password_hash: Option<String>,
}

/// What a reader of a link sees of the artifact, and nothing else: no thread, project, author or
/// id.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicArtifact {
    /// What it is drawn as.
    pub kind: ArtifactKind,
    /// Its title.
    pub title: String,
    /// The number of its latest version, which is the one that is shown.
    pub version: i32,
    /// The whole source of that version.
    pub content: String,
    /// When that version was written, as ISO 8601.
    pub updated_at: String,
}

/// A link made but not yet stored in the artifact's row.
pub(crate) struct NewLink {
    pub(crate) hash: TokenHash,
    pub(crate) envelope: Vec<u8>,
}

/// Whether `token` can be a link's token at all, so a malformed one is answered without a lookup.
pub(crate) fn well_formed(token: &str) -> bool {
    token.len() == PUBLIC_TOKEN_LEN
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn link_owner(id: &str) -> String {
    format!("artifact-link:{id}")
}

fn text_of(plain: &[u8]) -> Result<Secret, StoreError> {
    std::str::from_utf8(plain)
        .map(Secret::new)
        .map_err(|_| StoreError::MalformedEnvelope("the secret is not text"))
}

fn no_links() -> StoreError {
    StoreError::Conflict("this gateway serves one computer: its artifacts have no link")
}

#[cfg(test)]
mod tests {
    use super::well_formed;

    #[test]
    fn only_a_token_shaped_text_is_looked_up() {
        assert!(well_formed(&"a".repeat(43)));
        assert!(well_formed(&format!("{}a-_", "Z9".repeat(20))));
        assert!(!well_formed(&"a".repeat(42)));
        assert!(!well_formed(&"a".repeat(44)));
        assert!(!well_formed(&format!("{}=", "a".repeat(42))));
        assert!(!well_formed(&format!("{}/", "a".repeat(42))));
    }
}
