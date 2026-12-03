//! The Jian relay this gateway links to, with its key kept out of `--help`.

use clap::Args;
use jian_server::RelayConfig;
use jian_store::secrets::Secret;

#[derive(Args, Clone, Default)]
pub struct RelayFlags {
    /// The Jian relay's base URL, such as `https://relay.example.com`. With `--relay-key`, the
    /// gateway links to it for webhooks and lets plugins call it to connect accounts.
    #[arg(
        long = "relay-url",
        env = "JIAN_RELAY_URL",
        value_name = "URL",
        global = true
    )]
    url: Option<String>,

    /// The relay key this gateway was issued. Holds a secret, so `--help` does not show its
    /// value.
    #[arg(
        long = "relay-key",
        env = "JIAN_RELAY_KEY",
        value_name = "KEY",
        hide_env_values = true,
        global = true
    )]
    key: Option<String>,
}

impl RelayFlags {
    /// The relay to link to, or `None` when neither flag is set. A blank value counts as not set.
    pub fn config(&self) -> anyhow::Result<Option<RelayConfig>> {
        let url = nonempty(self.url.as_deref());
        let key = nonempty(self.key.as_deref());
        match (url, key) {
            (None, None) => Ok(None),
            (Some(url), Some(key)) => Ok(Some(
                RelayConfig::new(url, Secret::new(key))
                    .map_err(|error| anyhow::anyhow!("JIAN_RELAY_URL: {error}"))?,
            )),
            _ => anyhow::bail!("JIAN_RELAY_URL and JIAN_RELAY_KEY must be set together"),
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
        }
    }

    #[test]
    fn the_relay_needs_both_its_url_and_its_key() {
        assert!(flags(None, Some(" ")).config().unwrap().is_none());
        let config = flags(Some("https://relay.example"), Some("jrk_synthetic.key"))
            .config()
            .unwrap()
            .unwrap();
        assert_eq!(config.url(), "https://relay.example");
        assert!(flags(Some("https://relay.example"), None).config().is_err());
        assert!(flags(None, Some("jrk_synthetic.key")).config().is_err());
        assert!(
            flags(Some("http://relay.example"), Some("jrk_synthetic.key"))
                .config()
                .is_err()
        );
    }
}
