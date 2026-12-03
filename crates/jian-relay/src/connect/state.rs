//! The signed state that carries a sign-in through the provider and back, and the PKCE check.
//!
//! The relay keeps nothing between `start` and the provider's callback: what the callback needs
//! travels in the state, signed with HMAC-SHA256 under the relay's `state_secret`. A state names
//! the key, the tenant, the gateway's `account_ref`, the PKCE challenge, the provider and the
//! `return_to`, so a callback can neither move a sign-in to another key or tenant nor send the
//! browser anywhere the key's origin does not cover.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::{digest, hmac};
use serde::{Deserialize, Serialize};

use crate::store::constant_time_eq;

/// How long a sign-in may take between `start` and the provider's callback, in seconds: the
/// gateway's own pending connect lives as long.
pub(crate) const STATE_TTL: i64 = 10 * 60;

/// What a state says.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectState {
    /// The id of the key that started the sign-in.
    pub key: String,
    /// The tenant the sign-in is for.
    pub tenant: String,
    /// The gateway's own reference for the account being connected.
    pub account_ref: String,
    /// The PKCE challenge.
    pub challenge: String,
    /// The provider, so a state of one provider is refused at another's callback.
    pub provider: String,
    /// Where the browser goes back to, already checked against the key's origin.
    pub return_to: String,
    /// When the state stops working, in Unix seconds.
    pub expires_at: i64,
}

/// `payload.tag`, both base64url: the payload is the JSON of `state`, the tag its HMAC.
pub(crate) fn sign(key: &hmac::Key, state: &ConnectState) -> Result<String, serde_json::Error> {
    let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(state)?);
    let tag = hmac::sign(key, payload.as_bytes());
    Ok(format!(
        "{payload}.{}",
        URL_SAFE_NO_PAD.encode(tag.as_ref())
    ))
}

/// The state `text` carries, when its tag is the relay's and it has not expired by `now`. The tag
/// is checked first, in constant time, so nothing of an unsigned payload is ever parsed.
pub(crate) fn verify(key: &hmac::Key, text: &str, now: i64) -> Option<ConnectState> {
    let (payload, tag) = text.split_once('.')?;
    let tag = URL_SAFE_NO_PAD.decode(tag).ok()?;
    hmac::verify(key, payload.as_bytes(), &tag).ok()?;
    let state: ConnectState =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()?;
    (state.expires_at > now).then_some(state)
}

/// A PKCE S256 challenge: 43 characters of base64url, the encoding of a SHA-256. Anything else
/// (a `plain` challenge among it) is refused at `start`.
pub(crate) fn is_s256_challenge(challenge: &str) -> bool {
    challenge.len() == 43
        && challenge
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Whether `verifier` is the one whose S256 challenge is `challenge`, compared in constant time.
pub(crate) fn verifier_matches(verifier: &str, challenge: &str) -> bool {
    let computed = URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, verifier.as_bytes()));
    constant_time_eq(computed.as_bytes(), challenge.as_bytes())
}
