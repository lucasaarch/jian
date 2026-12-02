//! What each model provider can do and how it wants to be treated, so that no caller needs to
//! know which vendor it is talking to.
//!
//! The server, the store and the runtime ask here instead of matching on
//! [`ProviderKind`]: a new vendor is one more arm in [`capabilities`], not an edit to every
//! crate that handles accounts or streams.

use jian_core::{AccountMode, ProviderKind};

/// How an account of a vendor signs in other than with an API key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SignInFlow {
    /// A browser or device-code OAuth sign-in ([`crate::OAuthSignIn`]). The vault holds the
    /// tokens, which are renewed before they end.
    OAuth,
    /// A long-lived token the person makes with the vendor's own command line and pastes in.
    SetupToken,
}

/// A vendor's subscription sign-in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SignIn {
    /// How the person signs in.
    pub flow: SignInFlow,
    /// What the person knows the service as, for the words shown to them.
    pub service: &'static str,
}

/// How a provider's stream has to be treated by the turn that reads it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StreamQuirks {
    /// The provider may refuse a request that defers tool definitions to be loaded on demand,
    /// when its model is too old for the form.
    pub refuses_on_demand_tools: bool,
    /// The provider may refuse a tool schema that carries input examples, for the same reason.
    pub refuses_tool_examples: bool,
}

/// What one vendor's accounts and models can do.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Capabilities {
    /// The subscription sign-in, if the vendor has one.
    pub sign_in: Option<SignIn>,
    /// Whether a subscription's answers say how much of its usage windows is spent.
    pub subscription_usage: bool,
    /// How its stream has to be treated.
    pub stream_quirks: StreamQuirks,
    /// The program a subscription request has to present itself as, which the agent is not.
    pub carrier_program: Option<&'static str>,
}

impl Capabilities {
    /// Whether an account of `mode` signs in by OAuth, so its stored key is a pair of tokens and
    /// not a key.
    #[must_use]
    pub fn signs_in_by_oauth(&self, mode: AccountMode) -> bool {
        mode == AccountMode::Subscription
            && self
                .sign_in
                .is_some_and(|sign_in| sign_in.flow == SignInFlow::OAuth)
    }

    /// Whether an account of `mode` reports the usage of its subscription windows.
    #[must_use]
    pub fn reports_usage(&self, mode: AccountMode) -> bool {
        mode == AccountMode::Subscription && self.subscription_usage
    }
}

/// What a vendor's accounts and models can do.
#[must_use]
pub fn capabilities(kind: ProviderKind) -> Capabilities {
    match kind {
        ProviderKind::Anthropic => Capabilities {
            sign_in: Some(SignIn {
                flow: SignInFlow::SetupToken,
                service: "Claude",
            }),
            subscription_usage: true,
            stream_quirks: StreamQuirks {
                refuses_on_demand_tools: true,
                refuses_tool_examples: true,
            },
            carrier_program: Some("Claude Code"),
        },
        ProviderKind::OpenAi => Capabilities {
            sign_in: Some(SignIn {
                flow: SignInFlow::OAuth,
                service: "ChatGPT",
            }),
            stream_quirks: StreamQuirks {
                refuses_on_demand_tools: true,
                refuses_tool_examples: false,
            },
            ..Capabilities::default()
        },
        _ => Capabilities::default(),
    }
}

/// Whether the old install's `auth_mode` named an OAuth sign-in. Read only when an old install's
/// accounts are imported.
#[must_use]
pub fn is_legacy_sign_in_mode(auth_mode: &str) -> bool {
    auth_mode == "codex"
}

/// Checks the token of a subscription added by token: the vendor must take one, and a plain API
/// key sent as one would answer 401 on every call, so it is turned back here. The error is
/// worded for the person.
pub fn check_setup_token(kind: ProviderKind, token: Option<&str>) -> Result<(), &'static str> {
    let takes_token = capabilities(kind)
        .sign_in
        .is_some_and(|sign_in| sign_in.flow == SignInFlow::SetupToken);
    if !takes_token {
        return Err(
            "only a Claude subscription is added with a token; this vendor signs in another way",
        );
    }
    match token {
        None => Err("a Claude subscription needs the token of `claude setup-token`"),
        Some(token) if token.starts_with("sk-ant-api") => {
            Err("that is an API key; use the api mode, or the token of `claude setup-token`")
        }
        Some(_) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_subscription_of_a_vendor_with_oauth_holds_tokens() {
        let oauth = capabilities(ProviderKind::OpenAi);
        assert!(oauth.signs_in_by_oauth(AccountMode::Subscription));
        assert!(!oauth.signs_in_by_oauth(AccountMode::Api));
        assert!(
            !capabilities(ProviderKind::Anthropic).signs_in_by_oauth(AccountMode::Subscription)
        );
        assert!(!capabilities(ProviderKind::Groq).signs_in_by_oauth(AccountMode::Subscription));
    }

    #[test]
    fn a_setup_token_is_not_an_api_key_and_belongs_to_one_vendor() {
        assert!(check_setup_token(ProviderKind::Anthropic, Some("sk-ant-oat01-x")).is_ok());
        assert!(check_setup_token(ProviderKind::Anthropic, Some("sk-ant-api03-x")).is_err());
        assert!(check_setup_token(ProviderKind::Anthropic, None).is_err());
        assert!(check_setup_token(ProviderKind::OpenAi, Some("x")).is_err());
    }

    #[test]
    fn only_a_subscription_with_usage_windows_reports_them() {
        assert!(capabilities(ProviderKind::Anthropic).reports_usage(AccountMode::Subscription));
        assert!(!capabilities(ProviderKind::Anthropic).reports_usage(AccountMode::Api));
        assert!(!capabilities(ProviderKind::OpenAi).reports_usage(AccountMode::Subscription));
    }
}
