use std::fmt::{self, Write as _};

use crate::RelayError;

macro_rules! relay_id {
    ($(#[$doc:meta])* $name:ident, $prefix:literal) => {
        $(#[$doc])*
        #[derive(Clone, PartialEq, Eq, Hash)]
        pub struct $name(String);

        impl $name {
            #[allow(dead_code, reason = "G4.2 mints binding ids")]
            pub(crate) fn generate() -> Result<Self, RelayError> {
                Ok(Self(random_id($prefix)?))
            }

            /// An id read back from text, such as a path segment. Not checked against the
            /// database: a lookup of an unknown id finds nothing.
            pub fn parse(text: &str) -> Option<Self> {
                let rest = text.strip_prefix($prefix)?;
                let ok = rest.len() == 32 && rest.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
                ok.then(|| Self(text.to_owned()))
            }

            /// The id as text.
            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Debug for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}({})", stringify!($name), self.0)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }
    };
}

relay_id! {
    /// The id of a relay key. It is not secret: the key's own text is.
    KeyId, "rk_"
}
relay_id! {
    /// The id of a binding of an external id to a key and a tenant.
    BindingId, "rb_"
}

fn random_id(prefix: &str) -> Result<String, RelayError> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| RelayError::Random)?;
    let mut id = String::from(prefix);
    for byte in bytes {
        let _ = write!(id, "{byte:02x}");
    }
    Ok(id)
}
