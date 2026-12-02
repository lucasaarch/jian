//! The page an artifact is drawn in: `GET /v1/artifact-frame.html`.
//!
//! What an agent wrote runs in there, so the page is sealed. Its policy fetches nothing, from the
//! gateway included, and its sandbox gives it an origin that is nobody's: no cookie, no storage, and
//! no way to ask anything as the person who looks at it. That matters most on one's own computer,
//! where whoever asks from it is the owner.
//!
//! It is the same for everyone and holds nothing: the artifact goes in as a message from the panel,
//! which read it as whoever is signed in there. So it asks for no token.

use axum::http::header::{
    CACHE_CONTROL, CONTENT_SECURITY_POLICY, CONTENT_TYPE, REFERRER_POLICY, X_CONTENT_TYPE_OPTIONS,
};
use axum::response::{IntoResponse, Response};

const PAGE: &str = include_str!("../../assets/artifact-frame.html");

/// Nothing is loaded and nothing is sent. `frame-src 'none'` keeps what is drawn, which is a frame
/// given whole, from taking that frame to an address, which would carry words out in it.
const POLICY: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; \
     style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; \
     form-action 'none'; base-uri 'none'; frame-src 'none'; webrtc 'block'";

/// `GET /v1/artifact-frame.html`.
pub(crate) async fn page() -> Response {
    (
        [
            (CONTENT_TYPE, "text/html; charset=utf-8"),
            (CONTENT_SECURITY_POLICY, POLICY),
            (X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (REFERRER_POLICY, "no-referrer"),
            (CACHE_CONTROL, "no-cache"),
        ],
        PAGE,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The page says it too, and must not let through what the header does not. Only a header can
    /// sandbox.
    #[test]
    fn the_page_has_the_policy_it_is_served_with() {
        let policy = POLICY.strip_prefix("sandbox allow-scripts; ").unwrap();
        assert!(PAGE.contains(&format!("content=\"{policy}\"")));
        for hole in ["'unsafe-eval'", "allow-same-origin", "http:", "https:", "*"] {
            assert!(!POLICY.contains(hole), "{hole}");
        }
    }
}
