//! Who is calling: the bearer token, turned into a tenant and subject before any handler runs.
//! A caller on this computer shows one too: being on loopback proves nothing.
//!
//! The token is the only thing that names the tenant. No path, header or body field is read for
//! it, so a caller cannot ask for another tenant's data by saying so. A refusal never says
//! why (unknown, revoked, malformed all look alike), so it cannot be used to probe for tokens.

use std::net::SocketAddr;
use std::time::Duration;

use axum::extract::State;
use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::header::{
    AUTHORIZATION, RETRY_AFTER, SEC_WEBSOCKET_PROTOCOL, UPGRADE, WWW_AUTHENTICATE,
};
use axum::http::request::Parts;
use axum::http::{Extensions, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use jian_protocol::client::{CLIENT_PATH, CLIENT_SUBPROTOCOL, CLIENT_TOKEN_SUBPROTOCOL_PREFIX};
use jian_store::{Subject, TenantId, TokenHash, TokenKind};

use crate::AppState;
use crate::http::rate::{Limit, Verdict};
use crate::http::{Refusal, internal, refuse};

/// How many authentication attempts one address may make, and how fast it earns them back. A
/// worker that reconnects after a failure waits far longer than this lets through; the limit
/// only keeps a script from hammering the token lookup.
const ATTEMPTS: Limit = Limit {
    burst: 60,
    per_second: 2.0,
};

/// The rate limiter's key for everything one tenant does.
pub(crate) fn tenant_key(tenant: &TenantId) -> String {
    format!("tenant:{tenant}")
}

/// The caller of a request: whose token it holds and what that token may act as.
#[derive(Debug, Clone)]
pub struct Principal {
    /// The tenant the token belongs to.
    pub tenant: TenantId,
    /// What kind of token it is.
    pub kind: TokenKind,
    /// What it acts as within the tenant.
    pub subject: Subject,
    /// The token's hash, to check again later that it is still valid.
    pub token: TokenHash,
}

impl Principal {
    /// Whether this caller acts as the home's person: the owner token, a session or a paired
    /// phone. A home has one person and a phone is a client of it, so any of them may do anything
    /// in it, tokens and devices included; a machine's token may not.
    pub fn is_owner(&self) -> bool {
        matches!(
            self.kind,
            TokenKind::Owner | TokenKind::Session | TokenKind::Device
        )
    }
}

/// `POST /v1/auth/logout`: ends the session that made the call. The owner token is the
/// install's own and is changed where it is configured, not here.
pub(crate) async fn logout(
    State(app): State<AppState>,
    principal: Principal,
) -> Result<StatusCode, Refusal> {
    if principal.kind != TokenKind::Session {
        return Err(refuse(
            StatusCode::FORBIDDEN,
            "session_required",
            "only a session can sign out",
        ));
    }
    app.db
        .end_session(&principal.token)
        .await
        .map_err(|e| internal(&e))?;
    Ok(StatusCode::NO_CONTENT)
}

/// Why a request was not let in.
#[derive(Debug)]
pub enum AuthRejection {
    /// No token, or one that does not open anything.
    Unauthorized,
    /// Too many attempts from this address.
    TooMany(Duration),
    /// The token could not be checked; the cause is in the log.
    Unavailable,
}

impl IntoResponse for AuthRejection {
    fn into_response(self) -> Response {
        match self {
            Self::Unauthorized => {
                let mut response = StatusCode::UNAUTHORIZED.into_response();
                response
                    .headers_mut()
                    .insert(WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
                response
            }
            Self::TooMany(wait) => {
                let mut response = StatusCode::TOO_MANY_REQUESTS.into_response();
                if let Ok(seconds) = HeaderValue::from_str(&wait.as_secs().max(1).to_string()) {
                    response.headers_mut().insert(RETRY_AFTER, seconds);
                }
                response
            }
            Self::Unavailable => StatusCode::SERVICE_UNAVAILABLE.into_response(),
        }
    }
}

/// The token in `Authorization: Bearer <token>`.
pub(crate) fn bearer(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    (scheme.eq_ignore_ascii_case("bearer") && !token.trim().is_empty()).then(|| token.trim())
}

/// The token a browser puts in `Sec-WebSocket-Protocol: jian.v1, jian.token.<token>`, because a
/// page cannot set `Authorization` on a WebSocket. Only the client socket's upgrade reads it, so
/// no other route takes a credential from a header the caller does not control, and the query
/// string never carries one.
fn socket_subprotocol_token(parts: &Parts) -> Option<&str> {
    let upgrading = parts.headers.get(UPGRADE).is_some_and(|value| {
        value
            .to_str()
            .is_ok_and(|value| value.eq_ignore_ascii_case("websocket"))
    });
    if parts.method != Method::GET || parts.uri.path() != CLIENT_PATH || !upgrading {
        return None;
    }
    let offered = || {
        parts
            .headers
            .get_all(SEC_WEBSOCKET_PROTOCOL)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(','))
            .map(str::trim)
    };
    offered()
        .any(|protocol| protocol == CLIENT_SUBPROTOCOL)
        .then_some(())?;
    offered()
        .find_map(|protocol| protocol.strip_prefix(CLIENT_TOKEN_SUBPROTOCOL_PREFIX))
        .filter(|token| !token.is_empty())
}

/// The caller's address, or `unknown` when the server was started without connect info.
fn caller_address(parts: &Parts) -> String {
    caller_address_from_extensions(&parts.extensions)
}

fn caller_address_from_extensions(extensions: &Extensions) -> String {
    extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map_or_else(|| "unknown".to_owned(), |info| info.0.ip().to_string())
}

/// Authenticates a bearer request after its address bucket has admitted a lookup.
pub(crate) async fn authenticate_bearer(
    state: &AppState,
    headers: &HeaderMap,
    extensions: &Extensions,
) -> Result<Principal, AuthRejection> {
    let from = caller_address_from_extensions(extensions);
    if let Verdict::Limited { retry_after } =
        state.limiter.take(&format!("auth:{from}"), ATTEMPTS).await
    {
        return Err(AuthRejection::TooMany(retry_after));
    }
    let token = bearer(headers).ok_or(AuthRejection::Unauthorized)?;
    principal_for_token(state, token).await
}

/// The caller's address, for routes that have no token to count by.
pub(crate) struct Address(pub String);

impl FromRequestParts<AppState> for Address {
    type Rejection = std::convert::Infallible;

    fn from_request_parts(
        parts: &mut Parts,
        _: &AppState,
    ) -> impl Future<Output = Result<Self, Self::Rejection>> {
        std::future::ready(Ok(Self(caller_address(parts))))
    }
}

impl FromRequestParts<AppState> for Principal {
    type Rejection = AuthRejection;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if let Some(principal) = parts.extensions.get::<Principal>() {
            return Ok(principal.clone());
        }
        // By address, when the server was started with connect info. Behind a reverse proxy that
        // is the proxy's, so the bucket is shared by everyone behind it: size it for that.
        let from = caller_address(parts);
        if let Verdict::Limited { retry_after } =
            state.limiter.take(&format!("auth:{from}"), ATTEMPTS).await
        {
            return Err(AuthRejection::TooMany(retry_after));
        }
        let token = bearer(&parts.headers)
            .or_else(|| socket_subprotocol_token(parts))
            .ok_or(AuthRejection::Unauthorized)?;
        principal_for_token(state, token).await
    }
}

async fn principal_for_token(state: &AppState, token: &str) -> Result<Principal, AuthRejection> {
    match state.db.authenticate(token).await {
        Ok(Some(found)) => {
            if let Verdict::Limited { retry_after } = state
                .limiter
                .take(&tenant_key(&found.tenant), state.settings.tenant_requests)
                .await
            {
                return Err(AuthRejection::TooMany(retry_after));
            }
            Ok(Principal {
                tenant: found.tenant,
                kind: found.subject.kind(),
                subject: found.subject,
                token: found.token,
            })
        }
        Ok(None) => Err(AuthRejection::Unauthorized),
        Err(error) => {
            tracing::error!(%error, "could not check a token");
            Err(AuthRejection::Unavailable)
        }
    }
}
