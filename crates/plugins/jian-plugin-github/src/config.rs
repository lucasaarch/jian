//! What an installation account keeps: its settings (no secret) and its one vault secret (the
//! installation token between calls, and nothing else: the App's key stays in the relay).
//!
//! The settings a connect writes are
//! `{"externalId": "<installation id>", "installationId": <id>, "login": "<user or org>",
//! "accountType": "User" | "Organization", "apiBase": "https://api.github.com"}`, plus
//! `reviewAgent` once a person sets one. The vault starts as `{}` so the first token has a row to
//! be written under the vault's lock.

use jian_plugin_api::Secret;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::error::GithubError;

/// GitHub's own API address; another one is a GitHub Enterprise server, or a test's.
pub const DEFAULT_API_BASE: &str = "https://api.github.com";

/// The settings of one installation. Nothing secret: the owner reads this.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    /// The installation this account acts as: what the relay mints its tokens for. Zero (absent)
    /// only in an account made with a personal access token, which [`Config::parse`] refuses.
    #[serde(default)]
    pub installation_id: u64,
    /// The user or organization the installation is on. Which installation owns a repo is
    /// decided by this (see [`crate::account::owner_of`]).
    pub login: String,
    /// The API address, without a trailing `/`.
    #[serde(default = "default_base")]
    pub api_base: String,
    /// The agent a pull request is handed to for review when GitHub says one was opened or
    /// pushed to (an id of the workspace). Without it nothing is reviewed on its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_agent: Option<String>,
}

fn default_base() -> String {
    DEFAULT_API_BASE.to_owned()
}

impl Config {
    /// Reads the account's settings. An account with no installation was made with a personal
    /// access token, which Jian no longer uses: it is told to connect again, not read as broken.
    pub fn parse(config: &Value) -> Result<Self, GithubError> {
        let parsed: Self = serde_json::from_value(config.clone())
            .map_err(|_| GithubError::Config("the settings are missing the installation"))?;
        if parsed.installation_id == 0 {
            return Err(GithubError::TokenAccount);
        }
        parsed.validated()
    }

    /// The settings of a new account for `installation_id` on `login`, as a connect stores them.
    /// `externalId` is the installation id in decimal, the form `Plugin::external_id` reads from
    /// a delivery, so the gateway matches deliveries to this account.
    pub fn for_installation(
        installation_id: u64,
        login: &str,
        account_type: Option<&str>,
    ) -> Result<Value, GithubError> {
        if installation_id == 0 {
            return Err(GithubError::Config("the installation id is a number"));
        }
        let config = Self {
            installation_id,
            login: login.trim().to_owned(),
            api_base: DEFAULT_API_BASE.to_owned(),
            review_agent: None,
        }
        .validated()?;
        let mut settings = json!({
            "externalId": installation_id.to_string(),
            "installationId": installation_id,
            "login": config.login,
            "apiBase": config.api_base,
        });
        if let Some(kind) = account_type.filter(|kind| is_name(kind)) {
            settings["accountType"] = kind.into();
        }
        Ok(settings)
    }

    /// The same, when the values are usable: an http(s) base and a login that is a name.
    pub fn validated(mut self) -> Result<Self, GithubError> {
        let url = url::Url::parse(&self.api_base)
            .map_err(|_| GithubError::Config("the API address is not a URL"))?;
        if !matches!(url.scheme(), "http" | "https") || url.host().is_none() {
            return Err(GithubError::Config("the API address must be http or https"));
        }
        if !url.username().is_empty() || url.password().is_some() || url.query().is_some() {
            return Err(GithubError::Config(
                "the API address carries no credentials",
            ));
        }
        let trimmed = self.api_base.trim_end_matches('/').len();
        self.api_base.truncate(trimmed);
        if !is_name(&self.login) {
            return Err(GithubError::Config("the login is not a GitHub name"));
        }
        Ok(self)
    }
}

/// A user, organization or repository name as GitHub allows it: nothing that could change a
/// request's path.
pub(crate) fn is_name(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 100
        && text != "."
        && text != ".."
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// The account's vault secret: the installation token the relay last minted, and nothing else.
/// A key left by an older version is not read, and the next token written drops it.
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Credentials {
    /// The installation token in use, kept so concurrent calls and runs share one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    /// When `token` stops working, Unix seconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
}

/// Prints no value: a `{:?}` in a log must not show a token.
impl std::fmt::Debug for Credentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Credentials")
            .field("token", &self.token.is_some())
            .finish_non_exhaustive()
    }
}

impl Credentials {
    /// Reads a stored secret.
    pub fn read(secret: &Secret) -> Result<Self, GithubError> {
        serde_json::from_str(secret.expose())
            .map_err(|_| GithubError::Config("the stored credentials are not readable"))
    }

    /// Writes the document the vault keeps.
    pub fn seal(&self) -> Result<Secret, GithubError> {
        serde_json::to_string(self)
            .map(Secret::new)
            .map_err(|_| GithubError::Config("the credentials could not be written"))
    }

    /// The token, when it still has at least `margin` seconds at `now`.
    #[must_use]
    pub fn fresh(&self, now: i64, margin: i64) -> Option<&str> {
        match (&self.token, self.expires_at) {
            (Some(token), Some(end)) if end - now > margin => Some(token),
            _ => None,
        }
    }
}
