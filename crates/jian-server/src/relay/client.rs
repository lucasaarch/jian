//! Where the relay is, the key the gateway calls it with, and its HTTPS calls.

use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;

use jian_plugin_api::{HostError, RelayCall};
use jian_protocol::relay::link::LINK_PATH;
use jian_protocol::relay::{self, ProviderId, RelayRefusal};
use jian_store::TenantId;
use jian_store::secrets::Secret;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use url::{Host, Url};

/// How long one call to the relay may take, the answer included.
const CALL_TIMEOUT: Duration = Duration::from_secs(30);

/// The relay this gateway uses: its base URL and the relay key, which names this deployment to it.
#[derive(Debug)]
pub struct RelayConfig {
    /// `https://relay.example`, with no `/` at the end.
    base: String,
    key: Secret,
}

impl RelayConfig {
    /// The relay at `url` (`https`, or `http` on a loopback address only), called with `key`.
    ///
    /// # Errors
    ///
    /// [`RelayError::InvalidUrl`] for another scheme, credentials, a query or a fragment in the
    /// URL; [`RelayError::EmptyKey`] for a blank key.
    pub fn new(url: &str, key: Secret) -> Result<Self, RelayError> {
        let parsed = Url::parse(url.trim()).map_err(|_| RelayError::InvalidUrl)?;
        let loopback = match parsed.host() {
            Some(Host::Ipv4(ip)) => IpAddr::V4(ip).is_loopback(),
            Some(Host::Ipv6(ip)) => IpAddr::V6(ip).is_loopback(),
            Some(Host::Domain(name)) => name == "localhost",
            None => false,
        };
        let scheme_ok = match parsed.scheme() {
            "https" => parsed.host().is_some(),
            // The key would travel in the clear: only to a relay on this machine.
            "http" => loopback,
            _ => false,
        };
        if !scheme_ok
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err(RelayError::InvalidUrl);
        }
        if key.expose().trim().is_empty() {
            return Err(RelayError::EmptyKey);
        }
        Ok(Self {
            base: parsed.as_str().trim_end_matches('/').to_owned(),
            key,
        })
    }

    /// The relay's base URL, with no `/` at the end.
    #[must_use]
    pub fn url(&self) -> &str {
        &self.base
    }

    /// The relay key.
    pub(crate) fn key(&self) -> &Secret {
        &self.key
    }

    /// Where the link connects: the base URL as `ws`/`wss`, under [`LINK_PATH`].
    pub(crate) fn link_url(&self) -> String {
        let socket = if let Some(rest) = self.base.strip_prefix("https://") {
            format!("wss://{rest}")
        } else if let Some(rest) = self.base.strip_prefix("http://") {
            format!("ws://{rest}")
        } else {
            self.base.clone()
        };
        format!("{socket}{LINK_PATH}")
    }
}

/// Why a relay call or the relay's configuration failed. No variant carries the key.
#[derive(Debug, thiserror::Error)]
pub enum RelayError {
    /// The gateway has no relay.
    #[error("relay not configured")]
    NotConfigured,
    /// The relay URL is not one the gateway sends its key to.
    #[error(
        "the relay URL must be https (http only on loopback), without credentials, query or fragment"
    )]
    InvalidUrl,
    /// The relay key is blank.
    #[error("the relay key is empty")]
    EmptyKey,
    /// The relay refused the call and said why.
    #[error("the relay refused the call: {}", .refusal.message)]
    Refused {
        /// The HTTP status.
        status: u16,
        /// What the relay said.
        refusal: RelayRefusal,
    },
    /// The relay answered a status without a refusal it could be read as.
    #[error("the relay answered {0}")]
    Status(u16),
    /// The relay could not be reached.
    #[error("the relay could not be reached: {0}")]
    Unreachable(String),
    /// The relay's answer is not what the call expects.
    #[error("the relay's answer could not be read: {0}")]
    Unreadable(String),
}

/// The relay's HTTPS calls. The default has no relay: every call fails with
/// [`RelayError::NotConfigured`]. Cloning is cheap.
#[derive(Clone, Default)]
pub struct RelayClient {
    inner: Option<Arc<Inner>>,
}

struct Inner {
    config: Arc<RelayConfig>,
    http: reqwest::Client,
}

impl RelayClient {
    /// A client of the relay `config` names.
    #[must_use]
    pub fn new(config: Arc<RelayConfig>) -> Self {
        // The operator names the relay, so a relay on this machine or its network is reachable
        // from either edition; nothing a tenant says can point these calls anywhere else.
        let http = crate::channels::outbound::client(true, CALL_TIMEOUT);
        Self {
            inner: Some(Arc::new(Inner { config, http })),
        }
    }

    /// Whether there is a relay to call.
    #[must_use]
    pub fn is_configured(&self) -> bool {
        self.inner.is_some()
    }

    /// Posts `body` to `path` under the relay's URL with the relay key and reads the JSON answer.
    /// An empty answer reads as `null`.
    ///
    /// # Errors
    ///
    /// [`RelayError`]: no relay, a refusal, another status, the relay unreachable, or an answer
    /// that is not an `A`.
    pub async fn call<B: Serialize + ?Sized, A: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<A, RelayError> {
        let inner = self.inner.as_ref().ok_or(RelayError::NotConfigured)?;
        let response = inner
            .http
            .post(format!("{}{path}", inner.config.base))
            .bearer_auth(inner.config.key.expose())
            .json(body)
            .send()
            .await
            .map_err(|e| RelayError::Unreachable(e.without_url().to_string()))?;
        let status = response.status();
        let bytes = response
            .bytes()
            .await
            .map_err(|e| RelayError::Unreachable(e.without_url().to_string()))?;
        if !status.is_success() {
            return Err(serde_json::from_slice::<RelayRefusal>(&bytes).map_or(
                RelayError::Status(status.as_u16()),
                |refusal| RelayError::Refused {
                    status: status.as_u16(),
                    refusal,
                },
            ));
        }
        let text: &[u8] = if bytes.is_empty() { b"null" } else { &bytes };
        serde_json::from_slice(text).map_err(|e| RelayError::Unreadable(e.to_string()))
    }

    /// A plugin's call: `path` must be one of the relay's calls for the provider named like the
    /// plugin, and a call that names a tenant names this one, whatever the plugin put there. So a
    /// plugin reaches only its own provider's bindings, and only the tenant it runs in.
    pub(crate) async fn plugin_call(
        &self,
        plugin: &str,
        tenant: &TenantId,
        call: RelayCall,
    ) -> Result<Value, HostError> {
        let refused = |why: &str| HostError::Refused(why.to_owned());
        let provider = ProviderId::try_from(plugin)
            .map_err(|_| refused("this plugin's id is not a relay provider"))?;
        let RelayCall { path, mut body } = call;
        let names_tenant = if [
            relay::connect_start_path(&provider),
            relay::connect_unbind_path(&provider),
            relay::access_token_path(&provider),
        ]
        .contains(&path)
        {
            true
        } else if [
            relay::connect_exchange_path(&provider),
            relay::token_refresh_path(&provider),
        ]
        .contains(&path)
        {
            false
        } else {
            return Err(refused("not a relay call of this plugin's provider"));
        };
        let Some(object) = body.as_object_mut() else {
            return Err(refused("a relay call's body is a JSON object"));
        };
        if names_tenant {
            object.insert("tenant".to_owned(), Value::from(tenant.as_str()));
        }
        self.call(&path, &body).await.map_err(|error| match error {
            RelayError::NotConfigured => HostError::RelayNotConfigured,
            RelayError::Refused { refusal, .. } => HostError::RelayRefused {
                code: serde_json::to_value(refusal.code)
                    .ok()
                    .and_then(|code| code.as_str().map(str::to_owned))
                    .unwrap_or_default(),
                message: refusal.message,
            },
            other => HostError::Failed(other.to_string()),
        })
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn config(url: &str) -> Result<RelayConfig, RelayError> {
        RelayConfig::new(url, Secret::new("jrk_synthetic.key"))
    }

    #[test]
    fn the_key_goes_only_to_https_or_a_loopback_http_relay() {
        assert_eq!(
            config("https://relay.example/").unwrap().link_url(),
            "wss://relay.example/v1/link"
        );
        assert_eq!(
            config("http://127.0.0.1:9000").unwrap().link_url(),
            "ws://127.0.0.1:9000/v1/link"
        );
        for bad in [
            "http://relay.example",
            "https://user:pw@relay.example",
            "https://relay.example/?a=1",
            "https://relay.example/#x",
            "ftp://relay.example",
            "not a url",
        ] {
            assert!(matches!(config(bad), Err(RelayError::InvalidUrl)), "{bad}");
        }
        assert!(matches!(
            RelayConfig::new("https://relay.example", Secret::new("  ")),
            Err(RelayError::EmptyKey)
        ));
    }

    #[tokio::test]
    async fn a_plugin_reaches_only_its_own_providers_calls() {
        let client = RelayClient::default();
        let tenant = TenantId::parse("acme").unwrap();
        let call = |path: &str| RelayCall {
            path: path.to_owned(),
            body: serde_json::json!({}),
        };
        let other = client
            .plugin_call("linear", &tenant, call("/v1/connect/github/start"))
            .await;
        assert!(matches!(other, Err(HostError::Refused(_))), "{other:?}");
        let not_object = client
            .plugin_call(
                "linear",
                &tenant,
                RelayCall {
                    path: "/v1/connect/linear/start".to_owned(),
                    body: Value::Null,
                },
            )
            .await;
        assert!(matches!(not_object, Err(HostError::Refused(_))));
        let unconfigured = client
            .plugin_call("linear", &tenant, call("/v1/connect/linear/start"))
            .await;
        assert!(matches!(unconfigured, Err(HostError::RelayNotConfigured)));
    }
}
