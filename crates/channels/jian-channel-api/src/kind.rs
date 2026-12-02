//! The name of a channel: an opaque string that a [`ChannelProvider`](crate::ChannelProvider)
//! registers. The gateway never matches on one; it asks the registry what a name stands for.

use std::fmt;

use serde::{Deserialize, Serialize};

/// The longest name, in bytes.
const MAX_KIND_BYTES: usize = 32;

/// Which channel an account is on. It holds only the name.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ChannelKind(String);

impl ChannelKind {
    /// The kind called `name`. Whether any provider is registered under it is the registry's
    /// answer, not this constructor's.
    #[must_use]
    pub fn new(name: &str) -> Self {
        Self(name.to_owned())
    }

    /// The name stored and shown.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Whether the name is one a provider may register: 1 to 32 lowercase letters, digits or `_`.
    /// A name is stored in a column and put in a URL, so nothing else is allowed.
    #[must_use]
    pub fn is_well_formed(&self) -> bool {
        !self.0.is_empty()
            && self.0.len() <= MAX_KIND_BYTES
            && self
                .0
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    }
}

impl fmt::Display for ChannelKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_lowercase_names_are_well_formed() {
        assert!(ChannelKind::new("some_chat2").is_well_formed());
        for bad in ["", "Upper", "a b", "a/b", "a-b", &"x".repeat(33)] {
            assert!(!ChannelKind::new(bad).is_well_formed(), "{bad:?}");
        }
    }

    #[test]
    fn a_kind_is_its_name_on_the_wire() {
        let kind = ChannelKind::new("some_chat");
        assert_eq!(serde_json::to_string(&kind).unwrap(), "\"some_chat\"");
    }
}
