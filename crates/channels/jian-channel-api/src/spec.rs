//! What a channel declares about itself, so the gateway can validate, route and explain without
//! knowing which channel it is.

use crate::ChannelKind;

/// The longest credential the gateway accepts, in bytes.
const MAX_CREDENTIAL_BYTES: usize = 512;

/// The one credential a person types when they add an account, such as a bot token. It is a
/// single word, goes to the vault and is never echoed back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CredentialSpec {
    /// What it is called to a person: "bot token".
    pub label: String,
    /// Whether an account cannot be made without it.
    pub required: bool,
}

/// How the channel's deliveries are authenticated when the provider pushes them over HTTP.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct IngressSpec {
    /// The header whose value is the secret the account was registered with, handed to
    /// [`Channel::receive_push`](crate::Channel::receive_push). `None` for a channel with no
    /// per-account secret.
    pub secret_header: Option<String>,
    /// The headers the channel's shared webhook ([`ChannelWebhook`](crate::ChannelWebhook))
    /// reads, lowercase. Only these reach it.
    pub webhook_headers: Vec<String>,
}

/// Everything the gateway needs to know about a channel without running it.
#[derive(Clone, Debug)]
pub struct ChannelSpec {
    /// The name the channel is registered under.
    pub kind: ChannelKind,
    /// The credential an account takes, if it takes one. Without it, an account is linked by
    /// pairing or by [`ChannelConnect`](crate::ChannelConnect).
    pub credential: Option<CredentialSpec>,
    /// How its pushed deliveries are authenticated.
    pub ingress: IngressSpec,
    /// Whether an agent may hold several accounts on this channel, each at its own address
    /// (the address is learned when the account is linked), and several agents may hold
    /// accounts at the same one: a delivery for the address then reaches every one of them.
    pub multi_account: bool,
    /// What an agent must know to address someone on this channel, in a sentence or two. It is
    /// shown to the model with the people tools.
    pub help: Option<String>,
}

impl ChannelSpec {
    /// A spec for `kind` with no credential, no ingress, one account per agent and no help.
    #[must_use]
    pub fn new(kind: ChannelKind) -> Self {
        Self {
            kind,
            credential: None,
            ingress: IngressSpec::default(),
            multi_account: false,
            help: None,
        }
    }

    /// Checks what a person typed against the declared credential: the trimmed word to keep, or
    /// the reason it is refused.
    ///
    /// # Errors
    ///
    /// A text for the person: a credential given to a channel that takes none, a missing
    /// required one, or one that is not a single word of reasonable length.
    pub fn check_credential<'a>(&self, given: Option<&'a str>) -> Result<Option<&'a str>, String> {
        let given = given.map(str::trim).filter(|word| !word.is_empty());
        let Some(spec) = &self.credential else {
            return match given {
                Some(_) => Err(format!("a {} account takes no credential", self.kind)),
                None => Ok(None),
            };
        };
        match given {
            None if spec.required => {
                Err(format!("a {} account needs its {}", self.kind, spec.label))
            }
            Some(word)
                if word.len() > MAX_CREDENTIAL_BYTES || word.chars().any(char::is_whitespace) =>
            {
                Err(format!(
                    "the {} is one word of at most {MAX_CREDENTIAL_BYTES} characters",
                    spec.label
                ))
            }
            other => Ok(other),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_credential(required: bool) -> ChannelSpec {
        let mut spec = ChannelSpec::new(ChannelKind::new("some_chat"));
        spec.credential = Some(CredentialSpec {
            label: "bot token".to_owned(),
            required,
        });
        spec
    }

    #[test]
    fn a_channel_without_a_credential_refuses_one() {
        let spec = ChannelSpec::new(ChannelKind::new("some_chat"));
        assert_eq!(spec.check_credential(None), Ok(None));
        assert_eq!(spec.check_credential(Some("  ")), Ok(None));
        assert!(spec.check_credential(Some("abc")).is_err());
    }

    #[test]
    fn a_required_credential_must_be_one_short_word() {
        let spec = with_credential(true);
        assert!(spec.check_credential(None).is_err());
        assert!(spec.check_credential(Some("two words")).is_err());
        assert!(spec.check_credential(Some(&"x".repeat(513))).is_err());
        assert_eq!(spec.check_credential(Some(" abc ")), Ok(Some("abc")));
    }

    #[test]
    fn an_optional_credential_may_be_left_out() {
        assert_eq!(with_credential(false).check_credential(None), Ok(None));
    }
}
