//! The gateway's client of the Jian Cloud's marketplace endpoints: the only way it reads a
//! marketplace or a plugin. The gateway never calls GitHub.
//!
//! Every call carries the active Jian Cloud session as a bearer. Every bundle that comes back is
//! validated again here ([`validate`]): the gateway does not take the Cloud's word for sizes,
//! names, https and the hash.

use std::time::Duration;

use jian_plugin_formats::{
    CloudError, CloudErrorCode, Limits, MarketplaceSnapshot, PluginPackage, PluginSnapshot,
    validate,
};

/// The public Cloud, when `JIAN_CLOUD_URL` does not name another.
pub const DEFAULT_CLOUD_URL: &str = "https://cloud.usejian.app";

/// How long one call to the Cloud may take, whole. A cold read of a big plugin walks GitHub on the
/// Cloud's side; a cached one is quick.
const CLOUD_TIMEOUT: Duration = Duration::from_secs(60);

/// The most a Cloud answer may hold: the largest bundle [`Limits::DEFAULT`] allows, and room for
/// its JSON.
const MAX_ANSWER_BYTES: usize = 16 << 20;
/// Base64 expands the files and the JSON includes their paths.
const MAX_PACKAGE_ANSWER_BYTES: usize = 24 << 20;
const PACKAGE_PATH: &str = "/api/plugin-marketplaces/package";

/// Where the Jian Cloud is. Marketplace requests carry the caller's active Cloud session.
#[derive(Clone)]
pub struct CloudConfig {
    url: String,
}

impl std::fmt::Debug for CloudConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CloudConfig")
            .field("url", &self.url)
            .finish()
    }
}

impl Default for CloudConfig {
    /// The public Cloud. Requests still need the caller's Cloud session.
    fn default() -> Self {
        Self {
            url: DEFAULT_CLOUD_URL.to_owned(),
        }
    }
}

/// A Cloud address that is not an `https` URL (or `http` to this machine, for tests and a Cloud
/// run beside the gateway).
#[derive(Debug, thiserror::Error)]
#[error("the Cloud's address must be an https URL")]
pub struct InvalidCloudUrl;

impl CloudConfig {
    /// The Cloud at `url`.
    ///
    /// # Errors
    ///
    /// [`InvalidCloudUrl`] for an address that is not https (or http to a loopback host).
    pub fn new(url: &str) -> Result<Self, InvalidCloudUrl> {
        let parsed = url::Url::parse(url.trim()).map_err(|_| InvalidCloudUrl)?;
        let loopback = matches!(
            parsed.host(),
            Some(url::Host::Ipv4(ip)) if ip.is_loopback()
        ) || parsed.host_str() == Some("localhost");
        let ok = parsed.scheme() == "https" || (parsed.scheme() == "http" && loopback);
        if !ok || parsed.host().is_none() {
            return Err(InvalidCloudUrl);
        }
        Ok(Self {
            url: parsed.as_str().trim_end_matches('/').to_owned(),
        })
    }

    /// The Cloud's address.
    #[must_use]
    pub fn url(&self) -> &str {
        &self.url
    }
}

/// Why a read through the Cloud gave nothing. Its words are for the owner; none carries the key.
#[derive(Debug, thiserror::Error)]
pub(crate) enum CloudFailure {
    /// The Cloud said no: the key, the rate, what GitHub holds.
    #[error("{message}")]
    Said {
        /// Its kind.
        code: CloudErrorCode,
        /// Its words.
        message: String,
    },
    /// The Cloud could not be reached or answered something else.
    #[error("the Jian Cloud could not be reached: {0}")]
    Unreachable(String),
    /// The bundle the Cloud sent is not one this gateway takes.
    #[error("the plugin the Cloud sent is not valid: {0}")]
    Invalid(String),
}

/// Calls the Cloud at a gateway's [`CloudConfig`].
pub(crate) struct Cloud<'a>(pub(crate) &'a CloudConfig);

impl Cloud<'_> {
    /// Confirms that the session belongs to Jian Cloud, including for operations that only read
    /// the gateway's local marketplace/install records.
    pub(crate) async fn authorize(&self, session: &str) -> Result<(), CloudFailure> {
        static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
        let http = CLIENT.get_or_init(|| crate::channels::outbound::client(true, CLOUD_TIMEOUT));
        let response = http
            .get(format!("{}/api/plugin-marketplaces/session", self.0.url))
            .bearer_auth(session)
            .send()
            .await
            .map_err(|error| CloudFailure::Unreachable(error.without_url().to_string()))?;
        match response.status().as_u16() {
            204 => Ok(()),
            401 => Err(CloudFailure::Said {
                code: CloudErrorCode::Unauthorized,
                message: "sign in to a Jian Cloud account to use marketplaces".to_owned(),
            }),
            429 => Err(CloudFailure::Said {
                code: CloudErrorCode::RateLimited,
                message: "this Jian Cloud account has made too many marketplace requests"
                    .to_owned(),
            }),
            status => Err(CloudFailure::Unreachable(format!(
                "it answered HTTP {status}"
            ))),
        }
    }

    async fn get<T: serde::de::DeserializeOwned>(
        &self,
        session: &str,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, CloudFailure> {
        static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
        // No redirects (the client's policy): the session goes to the Cloud's address and nowhere
        // else. The Cloud's address is the operator's, so a private one is allowed.
        let http = CLIENT.get_or_init(|| crate::channels::outbound::client(true, CLOUD_TIMEOUT));
        let unreachable =
            |error: reqwest::Error| CloudFailure::Unreachable(error.without_url().to_string());
        let mut response = http
            .get(format!("{}{path}", self.0.url))
            .query(query)
            .bearer_auth(session)
            .send()
            .await
            .map_err(unreachable)?;
        let status = response.status();
        let limit = if path == PACKAGE_PATH {
            MAX_PACKAGE_ANSWER_BYTES
        } else {
            MAX_ANSWER_BYTES
        };
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(unreachable)? {
            if body.len() + chunk.len() > limit {
                return Err(CloudFailure::Unreachable(
                    "its answer is larger than a plugin may be".to_owned(),
                ));
            }
            body.extend_from_slice(&chunk);
        }
        if status.is_success() {
            return serde_json::from_slice(&body)
                .map_err(|_| CloudFailure::Unreachable("its answer is not readable".to_owned()));
        }
        match serde_json::from_slice::<CloudError>(&body) {
            Ok(error) => Err(CloudFailure::Said {
                code: error.code,
                message: error.message.chars().take(500).collect(),
            }),
            Err(_) => Err(CloudFailure::Unreachable(format!("it answered {status}"))),
        }
    }

    /// The complete regular files at the source commit already resolved for this install.
    pub(super) async fn package(
        &self,
        session: &str,
        snapshot: &PluginSnapshot,
    ) -> Result<PluginPackage, CloudFailure> {
        self.get(
            session,
            PACKAGE_PATH,
            &[
                ("repo", &snapshot.marketplace_repo),
                ("commit", &snapshot.marketplace_commit),
                ("name", &snapshot.entry),
                ("source_commit", &snapshot.source_commit),
            ],
        )
        .await
    }

    /// A marketplace at the head of `reference` (the default branch when `None`).
    pub(crate) async fn marketplace(
        &self,
        session: &str,
        repo: &str,
        reference: Option<&str>,
    ) -> Result<MarketplaceSnapshot, CloudFailure> {
        let mut query = vec![("repo", repo)];
        if let Some(reference) = reference {
            query.push(("ref", reference));
        }
        let snapshot: MarketplaceSnapshot = self
            .get(session, "/api/plugin-marketplaces", &query)
            .await?;
        let commit_ok = snapshot.commit.len() == 40
            && snapshot
                .commit
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        if !snapshot.repo.eq_ignore_ascii_case(repo) || !commit_ok {
            return Err(CloudFailure::Invalid(
                "it is not the marketplace that was asked for".to_owned(),
            ));
        }
        jian_plugin_formats::check_marketplace(&snapshot.marketplace, &Limits::DEFAULT)
            .map_err(|error| CloudFailure::Invalid(error.to_string()))?;
        Ok(snapshot)
    }

    /// The plugin `name` of the marketplace `repo` at `commit`, validated.
    pub(crate) async fn plugin(
        &self,
        session: &str,
        repo: &str,
        commit: &str,
        name: &str,
    ) -> Result<PluginSnapshot, CloudFailure> {
        let snapshot: PluginSnapshot = self
            .get(
                session,
                "/api/plugin-marketplaces/plugin",
                &[("repo", repo), ("commit", commit), ("name", name)],
            )
            .await?;
        let hex40 = |text: &str| {
            text.len() == 40
                && text
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        };
        if snapshot.entry != name
            || !snapshot.marketplace_repo.eq_ignore_ascii_case(repo)
            || snapshot.marketplace_commit != commit
            || !hex40(&snapshot.source_commit)
        {
            return Err(CloudFailure::Invalid(
                "it is not the plugin that was asked for".to_owned(),
            ));
        }
        validate(&snapshot.bundle, &Limits::DEFAULT)
            .map_err(|error| CloudFailure::Invalid(error.to_string()))?;
        Ok(snapshot)
    }
}
