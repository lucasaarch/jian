//! The OAuth sign-in of a vendor that has one, seen without the vendor's name: the server starts
//! it, completes it and keeps its tokens fresh through [`OAuthSignIn`], and asks
//! [`capabilities`](crate::capabilities) which vendors have it.

use jian_core::{AccountMode, ProviderKind};
use url::Url;

use crate::codex::{CodexAuth, DeviceLogin, Login, Tokens};
use crate::{HttpConfig, LlmError, capabilities};

/// Where a sign-in starts: the address that asks the person, and what to keep until the code
/// comes back.
pub type SignInStart = Login;
/// A device-code sign-in the person approves on another screen.
pub type DeviceSignIn = DeviceLogin;
/// The tokens a sign-in leaves. The vault holds them as one text ([`Tokens::to_secret`]).
pub type SignInTokens = Tokens;

/// The sign-in of one vendor.
#[derive(Clone, Debug)]
pub struct OAuthSignIn {
    auth: CodexAuth,
}

impl OAuthSignIn {
    /// A client for the vendor's sign-in server at `origin` ([`default_sign_in_origin`] outside
    /// tests). Fails for a vendor whose subscription does not sign in by OAuth.
    pub fn new(kind: ProviderKind, origin: &str, http: &HttpConfig) -> Result<Self, LlmError> {
        if !capabilities(kind).signs_in_by_oauth(AccountMode::Subscription) {
            return Err(LlmError::Config("this vendor has no sign-in"));
        }
        Ok(Self {
            auth: CodexAuth::new(origin, http)?,
        })
    }

    /// Starts a browser sign-in.
    pub fn begin(&self) -> Result<SignInStart, LlmError> {
        self.auth.begin()
    }

    /// Asks for a device code.
    pub async fn begin_device(&self) -> Result<DeviceSignIn, LlmError> {
        self.auth.begin_device_login().await
    }

    /// Whether the person approved a device code; `None` means still waiting.
    pub async fn poll_device(
        &self,
        login: &DeviceSignIn,
    ) -> Result<Option<SignInTokens>, LlmError> {
        self.auth
            .poll_device_login(login.device_auth_id.as_str(), &login.user_code)
            .await
    }

    /// Trades the code the browser came back with for the tokens.
    pub async fn exchange(&self, code: &str, verifier: &str) -> Result<SignInTokens, LlmError> {
        self.auth.exchange(code, verifier).await
    }

    /// The stored tokens, renewed if they have ended or are about to at `now` (Unix seconds).
    pub async fn ensure_fresh(&self, current: &str, now: u64) -> Result<SignInTokens, LlmError> {
        self.auth.ensure_fresh(current, now).await
    }
}

/// Where the vendor's sign-in server is, outside tests.
#[must_use]
pub fn default_sign_in_origin() -> &'static str {
    crate::CODEX_AUTH_ORIGIN
}

/// The code out of what the person pasted: the bare code, or the address the browser landed on.
/// An address that carries a `state` must carry this sign-in's, and one that carries an `error`
/// is the person's refusal at the service called `service`.
pub fn pasted_code(pasted: &str, state: &str, service: &str) -> Result<String, LlmError> {
    let invalid = |message: &str| LlmError::InvalidRequest(message.to_owned());
    let pasted = pasted.trim();
    if !pasted.contains("://") {
        return Ok(pasted.to_owned());
    }
    let url =
        Url::parse(pasted).map_err(|_| invalid("that is not the address the browser landed on"))?;
    let param = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    if param("error").is_some() {
        return Err(invalid(&format!(
            "the sign-in was refused at {service}; start again"
        )));
    }
    if param("state").is_some_and(|seen| seen != state) {
        return Err(invalid("that address belongs to another sign-in"));
    }
    param("code").ok_or_else(|| invalid("the address has no code"))
}
