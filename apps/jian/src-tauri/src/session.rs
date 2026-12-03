//! The panel's session: which gateway the app talks to and the credential that opens it.
//!
//! It lives in the OS keychain and nowhere else: never a file, never the panel's storage. Where
//! there is no keychain (Linux without a Secret Service) it lives in memory, so the person signs in
//! again on each start rather than the app falling back to a plain file.

use std::fmt;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::Duration;

use jian_protocol::auth::Me;
use keyring::Entry;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use url::{Host, Url};

/// The app's bundle identifier.
pub const SERVICE: &str = "app.usejian.desktop";
const ENTRY: &str = "panel";
const CHECK_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Cloud,
    Own,
}

/// What the keychain entry holds, as JSON.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Session {
    pub kind: Kind,
    pub gateway_url: String,
    pub token: String,
    pub expires_at: Option<String>,
    /// Empty until jian-cloud has a refresh. It lives with the session it renews, and only here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
}

// The token and the refresh token never reach a log through `{:?}`.
impl fmt::Debug for Session {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Session")
            .field("kind", &self.kind)
            .field("gateway_url", &self.gateway_url)
            .finish_non_exhaustive()
    }
}

/// What the panel gets: the credential it signs requests with, without the refresh token, which
/// only the host uses.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub kind: Kind,
    pub gateway_url: String,
    pub token: String,
    pub expires_at: Option<String>,
}

impl From<&Session> for SessionView {
    fn from(session: &Session) -> Self {
        Self {
            kind: session.kind,
            gateway_url: session.gateway_url.clone(),
            token: session.token.clone(),
            expires_at: session.expires_at.clone(),
        }
    }
}

/// One keychain entry of the app holding a `T` as JSON: the panel's session, or this computer's
/// machine token.
pub struct Store<T = Session> {
    entry: Option<Entry>,
    /// Holds the value where the keychain cannot.
    memory: Mutex<Option<T>>,
}

impl Store {
    /// The keychain of this system; memory only when it cannot make an entry.
    pub fn open() -> Self {
        Self::named(ENTRY)
    }

    /// The gateway refused the credential with a `401`. Until jian-cloud has a refresh this only
    /// forgets the session; when it does, this is where the host asks for a new one first.
    pub fn expired(&self) {
        self.clear();
    }
}

impl<T: Clone + Serialize + DeserializeOwned> Store<T> {
    /// The app's keychain entry `name`; memory only when it cannot make an entry.
    pub fn named(name: &str) -> Self {
        let entry = Entry::new(SERVICE, name)
            .inspect_err(
                |error| tracing::warn!(%error, entry = name, "no keychain: kept in memory"),
            )
            .ok();
        Self::with(entry)
    }

    pub fn with(entry: Option<Entry>) -> Self {
        Self {
            entry,
            memory: Mutex::new(None),
        }
    }

    pub fn current(&self) -> Option<T> {
        if let Some(entry) = &self.entry {
            match entry.get_password() {
                Ok(json) => match serde_json::from_str(&json) {
                    Ok(session) => return Some(session),
                    Err(_) => tracing::warn!("the keychain entry is not what the app wrote"),
                },
                Err(keyring::Error::NoEntry) => {}
                Err(error) => tracing::warn!(%error, "the keychain could not be read"),
            }
        }
        self.memory.lock().ok()?.clone()
    }

    pub fn set(&self, value: &T) {
        let kept = self.entry.as_ref().is_some_and(|entry| {
            serde_json::to_string(value)
                .map_err(|error| tracing::warn!(%error, "the entry could not be written"))
                .ok()
                .is_some_and(|json| {
                    entry
                        .set_password(&json)
                        .inspect_err(|error| tracing::warn!(%error, "the keychain refused it"))
                        .is_ok()
                })
        });
        if let Ok(mut memory) = self.memory.lock() {
            *memory = (!kept).then(|| value.clone());
        }
    }

    pub fn clear(&self) {
        if let Some(entry) = &self.entry {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(error) => tracing::warn!(%error, "the keychain entry could not be removed"),
            }
        }
        if let Ok(mut memory) = self.memory.lock() {
            *memory = None;
        }
    }
}

fn private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        IpAddr::V6(ip) => {
            ip.is_loopback()
                || ip.is_unique_local()
                || ip.is_unicast_link_local()
                // An IPv4 address written as IPv6 is judged as the IPv4 it is.
                || ip.to_ipv4_mapped().is_some_and(|v4| private(IpAddr::V4(v4)))
        }
    }
}

/// The gateway an own-server token may be sent to: `https://`, or `http://` only on this
/// computer or a private network, so the token never crosses the internet in clear.
pub fn own_server_url(text: &str) -> Result<Url, String> {
    let mut url = Url::parse(text.trim()).map_err(|_| "That is not a web address.".to_owned())?;
    let host = url.host().ok_or("That address has no host.")?;
    let near = match host {
        Host::Domain(name) => name.eq_ignore_ascii_case("localhost"),
        Host::Ipv4(ip) => private(IpAddr::V4(ip)),
        Host::Ipv6(ip) => private(IpAddr::V6(ip)),
    };
    match url.scheme() {
        "https" => {}
        "http" if near => {}
        "http" => {
            return Err(
                "A server on the internet needs https, so your token is not sent in clear."
                    .to_owned(),
            );
        }
        _ => return Err("The address must start with https:// or http://.".to_owned()),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(
            "Leave the password out of the address; it goes in the token field.".to_owned(),
        );
    }
    url.set_query(None);
    url.set_fragment(None);
    if !url.path().ends_with('/') {
        let path = format!("{}/", url.path());
        url.set_path(&path);
    }
    Ok(url)
}

/// Checks `token` with `GET /v1/me` and keeps the session only when the gateway says it is the
/// owner's. A machine's or a phone's token is refused: it cannot be the panel's credential.
pub async fn sign_in_own(store: &Store, gateway_url: &str, token: &str) -> Result<Session, String> {
    let url = own_server_url(gateway_url)?;
    let token = token.trim();
    if token.is_empty() {
        return Err("Paste the server's token.".to_owned());
    }
    jian_remote::tls::install_provider();
    let me_url = url
        .join("v1/me")
        .map_err(|_| "That is not a web address.".to_owned())?;
    let client = reqwest::Client::builder()
        .timeout(CHECK_TIMEOUT)
        // A redirect would carry the token somewhere the person did not type.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "The connection could not be set up.".to_owned())?;
    let response = client
        .get(me_url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| "The server did not answer.".to_owned())?;
    if matches!(response.status().as_u16(), 401 | 403) {
        return Err("The server did not accept that token.".to_owned());
    }
    if !response.status().is_success() {
        return Err("That does not look like a Jian server.".to_owned());
    }
    let me: Me = response
        .json()
        .await
        .map_err(|_| "That does not look like a Jian server.".to_owned())?;
    if me.kind != "owner" {
        return Err("That is not the server's owner token.".to_owned());
    }
    let session = Session {
        kind: Kind::Own,
        gateway_url: url.as_str().trim_end_matches('/').to_owned(),
        token: token.to_owned(),
        expires_at: None,
        refresh_token: None,
    };
    store.set(&session);
    Ok(session)
}

#[cfg(test)]
mod tests;
