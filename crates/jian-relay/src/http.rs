//! The relay's HTTP surface: the router, the state every handler shares, how a caller's key is
//! checked and how a failure becomes an answer.

use std::sync::{Arc, Weak};

use axum::Json;
use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use jian_protocol::relay::link::{LINK_PATH, MAX_EVENT_BODY_BYTES};
use jian_protocol::relay::{ProviderId, RefusalCode, RelayRefusal};
use ring::hmac;

use crate::{
    Clock, KeyId, Provider, ProviderApp, ProviderCtx, RelayConfig, RelayError, RelayStore,
};

/// What every request handler shares: the store, the HTTP client providers call out with, the
/// state signing key, the providers and the clock. Cloning it is cheap.
#[derive(Clone)]
pub struct RelayState(Arc<Inner>);

pub(crate) struct Inner {
    pub(crate) store: RelayStore,
    pub(crate) http: reqwest::Client,
    /// With no trailing slash.
    pub(crate) public_origin: String,
    pub(crate) state_key: hmac::Key,
    pub(crate) providers: crate::Providers,
    pub(crate) clock: Clock,
    pub(crate) link: crate::link::LinkHub,
}

impl RelayState {
    /// The state of a relay on `store`, which is already migrated. `http` is the client every
    /// provider call goes through; the binary builds it with its TLS provider and timeouts.
    /// `clock` is [`Clock::system`] outside tests. The configuration's database settings are the
    /// binary's, to open `store` with: they are not read here.
    pub fn new(
        config: RelayConfig,
        store: RelayStore,
        http: reqwest::Client,
        clock: Clock,
    ) -> Self {
        let state_key = hmac::Key::new(hmac::HMAC_SHA256, config.state_secret.expose().as_bytes());
        Self(Arc::new(Inner {
            store,
            http,
            public_origin: config.public_origin.trim_end_matches('/').to_owned(),
            state_key,
            providers: config.providers,
            clock,
            link: crate::link::LinkHub::new(),
        }))
    }

    pub(crate) fn inner(&self) -> &Inner {
        &self.0
    }

    /// A handle that does not keep the relay alive, for a task that should end with it.
    pub(crate) fn downgrade(&self) -> Weak<Inner> {
        Arc::downgrade(&self.0)
    }
}

impl std::fmt::Debug for RelayState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RelayState")
            .field("public_origin", &self.0.public_origin)
            .field("providers", &self.0.providers)
            .finish_non_exhaustive()
    }
}

impl Inner {
    /// The registered provider `segment` names, with the context to call it in.
    pub(crate) fn provider(
        &self,
        segment: &str,
    ) -> Result<(ProviderId, &Arc<dyn Provider>, ProviderCtx<'_>), ApiError> {
        let unknown = || ApiError::refused(RefusalCode::UnknownProvider, "no such provider here");
        let id = ProviderId::try_from(segment).map_err(|_| unknown())?;
        let Some((provider, app)) = self.providers.get(&id) else {
            return Err(if self.providers.is_unconfigured(&id) {
                ApiError::refused(
                    RefusalCode::UnknownProvider,
                    "this provider is not configured on this relay",
                )
            } else {
                unknown()
            });
        };
        let ctx = self.ctx(app);
        Ok((id, provider, ctx))
    }

    fn ctx<'a>(&'a self, app: &'a ProviderApp) -> ProviderCtx<'a> {
        ProviderCtx {
            http: &self.http,
            app,
            public_origin: &self.public_origin,
            now: self.clock.now(),
        }
    }

    /// The callback URL of `provider`, the one its app registration names.
    pub(crate) fn redirect_uri(&self, provider: &ProviderId) -> String {
        format!("{}/v1/callback/{provider}", self.public_origin)
    }

    /// The key the request's `Authorization: Bearer` presents, when it is valid and not revoked.
    pub(crate) async fn caller(&self, headers: &HeaderMap) -> Result<KeyId, ApiError> {
        let presented = headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .ok_or(ApiError::Unauthorized)?;
        self.store
            .verify_key(presented)
            .await?
            .ok_or(ApiError::Unauthorized)
    }
}

/// The relay's routes. A route a later part of the relay adds goes here too, so the binary serves
/// one router.
pub fn router(state: RelayState) -> Router {
    Router::new()
        .route(LINK_PATH, get(crate::link::connect))
        .route("/v1/connect/{provider}/start", post(crate::connect::start))
        .route("/v1/callback/{provider}", get(crate::connect::callback))
        .route(
            "/v1/connect/{provider}/exchange",
            post(crate::connect::exchange),
        )
        .route(
            "/v1/connect/{provider}/unbind",
            post(crate::connect::unbind),
        )
        .route("/v1/token/{provider}/refresh", post(crate::token::refresh))
        .route("/v1/token/{provider}/access", post(crate::token::access))
        .route(
            "/v1/webhook/{provider}",
            // axum's own limit is 2 MiB; a webhook may carry what one link event carries, and a
            // larger body is a 413 before any handler code runs.
            post(crate::webhook::receive).layer(DefaultBodyLimit::max(MAX_EVENT_BODY_BYTES)),
        )
        .with_state(state)
}

/// Why a request failed, as the caller is told.
#[derive(Debug)]
pub(crate) enum ApiError {
    /// No key, or one that does not verify.
    Unauthorized,
    /// A refusal of the contract, with its code.
    Refused(RefusalCode, &'static str),
    /// A body that is well-formed JSON but says something unusable.
    Invalid(&'static str),
    /// Anything else: told by its status only, logged here.
    Relay(RelayError),
}

impl ApiError {
    pub(crate) fn refused(code: RefusalCode, message: &'static str) -> Self {
        Self::Refused(code, message)
    }
}

impl From<RelayError> for ApiError {
    fn from(error: RelayError) -> Self {
        match error {
            RelayError::UnknownProvider(_) => {
                Self::refused(RefusalCode::UnknownProvider, "no such provider here")
            }
            RelayError::AccessNotProven => Self::refused(
                RefusalCode::AccessNotProven,
                "the sign-in did not prove access to what it would bind",
            ),
            RelayError::RefreshInvalid => Self::refused(
                RefusalCode::RefreshInvalid,
                "the provider no longer accepts this refresh token",
            ),
            other => Self::Relay(other),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self {
            Self::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                [(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"))],
            )
                .into_response(),
            Self::Refused(code, message) => {
                let status = match code {
                    RefusalCode::InvalidReturnTo | RefusalCode::RefreshInvalid => {
                        StatusCode::BAD_REQUEST
                    }
                    RefusalCode::HandleExpired => StatusCode::GONE,
                    RefusalCode::NotBound | RefusalCode::UnknownProvider => StatusCode::NOT_FOUND,
                    RefusalCode::AccessNotProven => StatusCode::FORBIDDEN,
                };
                let body = RelayRefusal {
                    code,
                    message: message.to_owned(),
                };
                (status, Json(body)).into_response()
            }
            Self::Invalid(why) => (StatusCode::UNPROCESSABLE_ENTITY, why).into_response(),
            Self::Relay(error) => {
                // The error carries no secret (see `RelayError`), so it may be logged whole; the
                // caller learns only the status.
                tracing::error!(%error, "a relay request failed");
                let status = match error {
                    RelayError::Unsupported { .. } => StatusCode::NOT_IMPLEMENTED,
                    RelayError::Provider { .. } => StatusCode::BAD_GATEWAY,
                    _ => StatusCode::INTERNAL_SERVER_ERROR,
                };
                status.into_response()
            }
        }
    }
}
