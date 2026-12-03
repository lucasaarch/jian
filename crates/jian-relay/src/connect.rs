//! Connecting an account through the relay's own app: `start`, the provider's callback,
//! `exchange` and `unbind`, the same for every provider.
//!
//! 1. `start` checks `return_to` against the key's origin and answers the provider's authorize
//!    URL, carrying a signed state (see [`state`]).
//! 2. The provider sends the browser to `GET /v1/callback/{provider}`. The relay checks the state,
//!    keeps what the redirect brought under a one-time handle for two minutes, and sends the
//!    browser to `return_to?handle=…`.
//! 3. `exchange` takes the handle once, checks the PKCE verifier, lets the provider swap the code
//!    and prove the person's access, and only then binds the external id to (key, tenant).
//! 4. `unbind` removes the caller's own binding.
//!
//! The relay keeps no token: what `exchange` gets from the provider goes to the gateway and is
//! dropped here.

mod state;

use axum::Json;
use axum::extract::{Path, RawQuery, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jian_protocol::relay::RefusalCode;
use jian_protocol::relay::connect::{
    ConnectExchangeBody, ConnectStartAnswer, ConnectStartBody, Exchanged, UnbindBody,
};
use jian_store::TokenHash;
use url::Url;

use crate::http::ApiError;
use crate::store::NewHandle;
use crate::{ExchangeRequest, KeyId, RelayError, RelayState, StartRequest};
use state::{ConnectState, STATE_TTL};

/// How long the code the provider sent back waits for the gateway's exchange, in seconds.
pub(crate) const HANDLE_TTL: i64 = 2 * 60;

/// The longest tenant, `account_ref` or external id the relay keeps, in bytes.
const ID_MAX: usize = 255;
/// The longest `return_to`, and the longest callback query, in bytes.
const URL_MAX: usize = 8 * 1024;

const HANDLE_GONE: &str = "the handle is unknown, already used or older than two minutes";

/// `POST /v1/connect/{provider}/start`.
pub(crate) async fn start(
    State(relay): State<RelayState>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Json(body): Json<ConnectStartBody>,
) -> Result<Json<ConnectStartAnswer>, ApiError> {
    let relay = relay.inner();
    let key = relay.caller(&headers).await?;
    let (id, provider, ctx) = relay.provider(&provider)?;
    if !bounded(&body.tenant) || !bounded(&body.account_ref) {
        return Err(ApiError::Invalid(
            "tenant and accountRef are 1 to 255 bytes",
        ));
    }
    if !state::is_s256_challenge(&body.code_challenge) {
        return Err(ApiError::Invalid(
            "codeChallenge must be a PKCE S256 challenge",
        ));
    }
    let origin = relay
        .store
        .key_origin(&key)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    if !under_origin(&body.return_to, &origin) {
        return Err(ApiError::refused(
            RefusalCode::InvalidReturnTo,
            "returnTo is not under the origin registered for this key",
        ));
    }
    let signed = state::sign(
        &relay.state_key,
        &ConnectState {
            key: key.as_str().to_owned(),
            tenant: body.tenant,
            account_ref: body.account_ref,
            challenge: body.code_challenge.clone(),
            provider: id.as_str().to_owned(),
            return_to: body.return_to,
            expires_at: relay.clock.now() + STATE_TTL,
        },
    )
    .map_err(|_| ApiError::Invalid("the sign-in could not be signed"))?;
    let redirect_uri = relay.redirect_uri(&id);
    let authorize_url = provider.authorize_url(
        &ctx,
        &StartRequest {
            state: &signed,
            code_challenge: &body.code_challenge,
            redirect_uri: &redirect_uri,
            params: body.params.as_ref(),
        },
    )?;
    Ok(Json(ConnectStartAnswer { authorize_url }))
}

/// `GET /v1/callback/{provider}`: where the provider sends the browser back. A person reads its
/// errors, so they are plain words; none says which check failed.
pub(crate) async fn callback(
    State(relay): State<RelayState>,
    Path(provider): Path<String>,
    RawQuery(query): RawQuery,
) -> Response {
    match land(&relay, &provider, query.as_deref().unwrap_or_default()).await {
        Ok(to) => {
            let Ok(location) = HeaderValue::from_str(to.as_str()) else {
                return browser_error(StatusCode::BAD_REQUEST);
            };
            (
                StatusCode::SEE_OTHER,
                [
                    (header::LOCATION, location),
                    (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
                    // The handle is in the URL: no page the gateway shows may pass it on.
                    (
                        header::REFERRER_POLICY,
                        HeaderValue::from_static("no-referrer"),
                    ),
                ],
            )
                .into_response()
        }
        Err(Landing::Refused) => browser_error(StatusCode::BAD_REQUEST),
        Err(Landing::Failed(error)) => {
            tracing::error!(%error, "a sign-in callback failed");
            browser_error(StatusCode::INTERNAL_SERVER_ERROR)
        }
    }
}

enum Landing {
    /// The state is missing, forged, of another provider or expired.
    Refused,
    Failed(RelayError),
}

/// Checks the callback's state and keeps the rest of its query under a new handle; answers where
/// to send the browser.
async fn land(relay: &RelayState, provider: &str, query: &str) -> Result<Url, Landing> {
    let relay = relay.inner();
    let (id, _, _) = relay.provider(provider).map_err(|_| Landing::Refused)?;
    if query.len() > URL_MAX {
        return Err(Landing::Refused);
    }
    let (states, rest): (Vec<_>, Vec<_>) = url::form_urlencoded::parse(query.as_bytes())
        .into_owned()
        .partition(|(name, _)| name == "state");
    let [(_, text)] = states.as_slice() else {
        return Err(Landing::Refused);
    };
    let now = relay.clock.now();
    let signed = state::verify(&relay.state_key, text, now).ok_or(Landing::Refused)?;
    if signed.provider != id.as_str() {
        return Err(Landing::Refused);
    }
    let key = KeyId::parse(&signed.key).ok_or(Landing::Refused)?;
    let mut to = Url::parse(&signed.return_to).map_err(|_| Landing::Refused)?;
    let handle = random_handle().map_err(Landing::Failed)?;
    relay
        .store
        .put_handle(
            NewHandle {
                hash: &TokenHash::of(&handle),
                key: &key,
                tenant: &signed.tenant,
                provider: &id,
                query: &rest,
                challenge: &signed.challenge,
                expires_at: now + HANDLE_TTL,
            },
            now,
        )
        .await
        .map_err(Landing::Failed)?;
    to.query_pairs_mut().append_pair("handle", &handle);
    Ok(to)
}

/// `POST /v1/connect/{provider}/exchange`.
pub(crate) async fn exchange(
    State(relay): State<RelayState>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Json(body): Json<ConnectExchangeBody>,
) -> Result<Json<Exchanged>, ApiError> {
    let relay = relay.inner();
    let key = relay.caller(&headers).await?;
    let (id, provider, ctx) = relay.provider(&provider)?;
    let pending = relay
        .store
        .take_handle(&TokenHash::of(&body.handle), &key, &id, relay.clock.now())
        .await?
        .ok_or(ApiError::refused(RefusalCode::HandleExpired, HANDLE_GONE))?;
    // The handle is spent already: a wrong verifier cannot be retried against it.
    if !state::verifier_matches(&body.code_verifier, &pending.challenge) {
        return Err(ApiError::refused(
            RefusalCode::HandleExpired,
            "the code verifier does not match the sign-in; start it again",
        ));
    }
    let redirect_uri = relay.redirect_uri(&id);
    let exchange = provider
        .exchange(
            &ctx,
            ExchangeRequest {
                query: &pending.query,
                code_verifier: &body.code_verifier,
                redirect_uri: &redirect_uri,
                params: body.params.as_ref(),
            },
        )
        .await?;
    if !bounded(&exchange.external.id) {
        return Err(RelayError::Provider {
            provider: id,
            reason: "the external id is empty or too long".to_owned(),
        }
        .into());
    }
    relay
        .store
        .bind(&key, &pending.tenant, &id, &exchange.external.id)
        .await?;
    Ok(Json(Exchanged {
        tokens: exchange.tokens,
        external: exchange.external,
    }))
}

/// `POST /v1/connect/{provider}/unbind`.
pub(crate) async fn unbind(
    State(relay): State<RelayState>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Json(body): Json<UnbindBody>,
) -> Result<StatusCode, ApiError> {
    let relay = relay.inner();
    let key = relay.caller(&headers).await?;
    let (id, _, _) = relay.provider(&provider)?;
    if relay
        .store
        .unbind(&key, &body.tenant, &id, &body.external_id)
        .await?
    {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::refused(
            RefusalCode::NotBound,
            "the external id is not bound to this key and tenant",
        ))
    }
}

fn bounded(text: &str) -> bool {
    !text.is_empty() && text.len() <= ID_MAX
}

/// Whether `return_to` has the same scheme, host and port as the key's `origin`, and nothing that
/// would make it read otherwise (credentials, a fragment the handle would land behind).
fn under_origin(return_to: &str, origin: &str) -> bool {
    let (Ok(to), Ok(origin)) = (Url::parse(return_to), Url::parse(origin)) else {
        return false;
    };
    return_to.len() <= URL_MAX
        && matches!(to.scheme(), "https" | "http")
        && to.username().is_empty()
        && to.password().is_none()
        && to.fragment().is_none()
        && to.origin() == origin.origin()
}

/// 256 random bits, base64url: a handle cannot be guessed within its two minutes.
fn random_handle() -> Result<String, RelayError> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| RelayError::Random)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn browser_error(status: StatusCode) -> Response {
    (
        status,
        "This sign-in link is not valid or has expired. Start again from Jian.",
    )
        .into_response()
}
