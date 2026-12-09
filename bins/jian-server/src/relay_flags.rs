//! The Jian relay this gateway links to, and the Jian Cloud marketplace endpoint.

use jian_server::{CloudConfig, DEFAULT_CLOUD_URL, RelayConfig};
use jian_store::secrets::Secret;

const DEFAULT_RELAY_URL: &str = "https://relay.usejian.app";

#[derive(Clone, Default)]
pub struct RelayFlags {
    /// An optional override for the Jian relay URL. The official relay is used when only a key is
    /// configured.
    url: Option<String>,

    /// The relay key this gateway was issued. Holds a secret, so it is never logged.
    key: Option<String>,

    /// The Jian Cloud's base URL (`JIAN_CLOUD_URL`), `https://cloud.usejian.app` when not set.
    cloud_url: Option<String>,
}

impl RelayFlags {
    pub fn from_env() -> anyhow::Result<Self> {
        Ok(Self {
            url: crate::environment::optional_string("JIAN_RELAY_URL")?,
            key: crate::environment::optional_string("JIAN_RELAY_KEY")?,
            cloud_url: crate::environment::optional_string("JIAN_CLOUD_URL")?,
        })
    }

    /// The Cloud that marketplaces are read through with the caller's active Cloud session.
    pub fn cloud(&self) -> anyhow::Result<CloudConfig> {
        let url = nonempty(self.cloud_url.as_deref()).unwrap_or(DEFAULT_CLOUD_URL);
        CloudConfig::new(url).map_err(|error| anyhow::anyhow!("JIAN_CLOUD_URL: {error}"))
    }

    /// The relay to link to, or `None` when no key is set. A blank value counts as not set.
    pub fn config(&self) -> anyhow::Result<Option<RelayConfig>> {
        let url = nonempty(self.url.as_deref());
        let key = nonempty(self.key.as_deref());
        match (url, key) {
            (None, None) => Ok(None),
            (Some(url), Some(key)) => Ok(Some(
                RelayConfig::new(url, Secret::new(key))
                    .map_err(|error| anyhow::anyhow!("JIAN_RELAY_URL: {error}"))?,
            )),
            (None, Some(key)) => Ok(Some(
                RelayConfig::new(DEFAULT_RELAY_URL, Secret::new(key))
                    .map_err(|error| anyhow::anyhow!("JIAN_RELAY_URL: {error}"))?,
            )),
            (Some(_), None) => anyhow::bail!("JIAN_RELAY_KEY must be set with JIAN_RELAY_URL"),
        }
    }
}

fn nonempty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn flags(url: Option<&str>, key: Option<&str>) -> RelayFlags {
        RelayFlags {
            url: url.map(str::to_owned),
            key: key.map(str::to_owned),
            cloud_url: None,
        }
    }

    #[test]
    fn the_relay_defaults_its_url_when_a_key_is_set() {
        assert!(flags(None, Some(" ")).config().unwrap().is_none());
        let default = flags(None, Some("jrk_synthetic.key"))
            .config()
            .unwrap()
            .unwrap();
        assert_eq!(default.url(), DEFAULT_RELAY_URL);
        let config = flags(Some("https://relay.example"), Some("jrk_synthetic.key"))
            .config()
            .unwrap()
            .unwrap();
        assert_eq!(config.url(), "https://relay.example");
        assert!(flags(Some("https://relay.example"), None).config().is_err());
        assert!(
            flags(Some("http://relay.example"), Some("jrk_synthetic.key"))
                .config()
                .is_err()
        );
    }

    #[test]
    fn the_cloud_defaults_to_the_public_one_without_using_the_relay_key() {
        let cloud = flags(None, None).cloud().unwrap();
        assert_eq!(cloud.url(), DEFAULT_CLOUD_URL);
        let mut with_key = flags(None, Some("jrk_synthetic.key"));
        with_key.cloud_url = Some("https://cloud.example/".to_owned());
        let cloud = with_key.cloud().unwrap();
        assert_eq!(cloud.url(), "https://cloud.example");
        with_key.cloud_url = Some("http://cloud.example".to_owned());
        assert!(with_key.cloud().is_err());
    }
}
