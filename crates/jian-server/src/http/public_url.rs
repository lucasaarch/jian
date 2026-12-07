//! Where the gateway is on the internet, which is what a link it hands out points at.

use url::Url;

/// The most of an id a link may carry.
const MAX_ID_BYTES: usize = 128;

/// The base URL of the panel, checked once at start-up so that a link built from it is never
/// the first place a typo shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicUrl(String);

/// Why a public URL was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum InvalidPublicUrl {
    /// Not an absolute URL.
    #[error("it is not a URL")]
    NotAUrl,
    /// Only `http` and `https` open in a browser.
    #[error("it must start with http:// or https://")]
    Scheme,
    /// Credentials, a query or a fragment in a base URL are a mistake, and a credential in a link
    /// is one that is mailed.
    #[error("it must have a host and no user, password, query or fragment")]
    Shape,
}

impl PublicUrl {
    /// Reads `https://jian.example.com` (or with a path the panel is served under, or a port).
    pub fn parse(text: &str) -> Result<Self, InvalidPublicUrl> {
        let url = Url::parse(text.trim()).map_err(|_| InvalidPublicUrl::NotAUrl)?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err(InvalidPublicUrl::Scheme);
        }
        if url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(InvalidPublicUrl::Shape);
        }
        Ok(Self(url.as_str().trim_end_matches('/').to_owned()))
    }

    /// Where a chat provider pushes what one account receives: the tenant and the account are
    /// in the path, so a delivery can only reach the account it names, in the tenant it
    /// names. `None` for an id that is not URL-safe.
    #[must_use]
    pub fn channel_webhook(&self, tenant: &str, account: &str) -> Option<String> {
        let base = self.id_link("v1/public/channels", tenant)?;
        let url = format!("{base}/{account}/webhook");
        self.id_link("v1/public/channels/x", account).map(|_| url)
    }

    /// Where a channel's provider sends a person back after they link an account. `None` for a
    /// channel name that is not URL-safe.
    #[must_use]
    pub fn channel_callback(&self, kind: &str) -> Option<String> {
        self.id_link("v1/public/channel-callback", kind)
    }

    /// Where the relay sends a person back once they connected an account of `plugin` in the
    /// browser: the tenant and the attempt's one-time reference are in the path, so the gateway
    /// finishes that one attempt, in that one tenant, with no token. `None` when an id is not
    /// URL-safe.
    #[must_use]
    pub fn plugin_callback(&self, plugin: &str, tenant: &str, account_ref: &str) -> Option<String> {
        let base = self.id_link("v1/public/plugin-callback", plugin)?;
        let checked = self
            .id_link("x", tenant)
            .and(self.id_link("x", account_ref));
        checked.map(|_| format!("{base}/{tenant}/{account_ref}"))
    }

    /// Where a channel's provider delivers events for all of its accounts. `None` for a channel
    /// name that is not URL-safe.
    #[must_use]
    pub fn channel_events(&self, kind: &str) -> Option<String> {
        self.id_link("v1/public/channel-events", kind)
    }

    /// The panel's own address, as the App's homepage.
    #[must_use]
    pub fn home(&self) -> &str {
        &self.0
    }

    /// `<base>/<path>/<id>`, for an id of URL-safe characters only.
    fn id_link(&self, path: &str, id: &str) -> Option<String> {
        let safe = !id.is_empty()
            && id.len() <= MAX_ID_BYTES
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        safe.then(|| format!("{}/{path}/{id}", self.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_sit_under_one_base_with_or_without_a_trailing_slash() {
        for base in ["https://jian.example.com", "https://jian.example.com/"] {
            let link = PublicUrl::parse(base).unwrap().channel_callback("kind1");
            assert_eq!(
                link.as_deref(),
                Some("https://jian.example.com/v1/public/channel-callback/kind1")
            );
        }
        let under_path = PublicUrl::parse(" http://localhost:3000/app ").unwrap();
        assert_eq!(
            under_path.channel_callback("k").as_deref(),
            Some("http://localhost:3000/app/v1/public/channel-callback/k")
        );
    }

    #[test]
    fn bases_that_cannot_open_in_a_browser_or_leak_are_refused() {
        assert_eq!(
            PublicUrl::parse("jian.example.com"),
            Err(InvalidPublicUrl::NotAUrl)
        );
        assert_eq!(
            PublicUrl::parse("ftp://jian.example.com"),
            Err(InvalidPublicUrl::Scheme)
        );
        assert_eq!(
            PublicUrl::parse("javascript:alert(1)"),
            Err(InvalidPublicUrl::Scheme)
        );
        for text in [
            "https://user:pass@jian.example.com",
            "https://jian.example.com/?a=1",
            "https://jian.example.com/#x",
        ] {
            assert_eq!(
                PublicUrl::parse(text),
                Err(InvalidPublicUrl::Shape),
                "{text}"
            );
        }
    }

    #[test]
    fn an_id_that_is_not_url_safe_is_not_put_in_a_link() {
        let base = PublicUrl::parse("https://jian.example.com").unwrap();
        for id in ["", "a b", "a&b=c", "a#b", "a/b", "a\r\nb", &"x".repeat(200)] {
            assert_eq!(base.channel_callback(id), None, "{id:?}");
            assert_eq!(base.plugin_callback(id, "acme", "ref"), None, "{id:?}");
            assert_eq!(base.plugin_callback("github", id, "ref"), None, "{id:?}");
            assert_eq!(base.plugin_callback("github", "acme", id), None, "{id:?}");
        }
        assert_eq!(
            base.plugin_callback("github", "acme", "r_e-f").as_deref(),
            Some("https://jian.example.com/v1/public/plugin-callback/github/acme/r_e-f")
        );
    }
}
