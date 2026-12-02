//! What the plain HTTP routes share: how a refusal looks, and the checks that come before any
//! work (is the caller the home's owner, has it tried too often).
//!
//! Sending a request to the replica that serves its tenant is the edge's job, as it is for the
//! WebSocket.

pub(crate) mod auth;
pub(crate) mod guard;
pub(crate) mod listener;
#[cfg(feature = "web-panel")]
pub(crate) mod panel;
pub(crate) mod public_url;
pub(crate) mod rate;
pub(crate) mod records;
pub(crate) mod route_table;
pub(crate) mod router;

pub(crate) use router::MAX_SMALL_BODY;

#[cfg(feature = "public-artifacts")]
use std::time::Duration;

use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
#[cfg(feature = "public-artifacts")]
use axum::http::header::RETRY_AFTER;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use jian_protocol::auth::{ErrorBody, Me};
use jian_protocol::health::{GatewayHealth, GatewayMode};
use jian_store::{StoreError, Subject, TenantCtx, TenantId};

use crate::AppState;
use crate::http::auth::Principal;
#[cfg(feature = "public-artifacts")]
use crate::http::rate::{Limit, Verdict};

/// A refusal, ready to send. Boxed so that `Result<_, Refusal>` stays small: a [`Response`] is
/// a hundred bytes and more, and would be copied on every `?`.
pub(crate) struct Refusal(Box<Response>);

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        *self.0
    }
}

impl From<Response> for Refusal {
    fn from(response: Response) -> Self {
        Self(Box::new(response))
    }
}

/// A refusal: the status, a code that does not change and a sentence for a person.
pub(crate) fn refuse(status: StatusCode, code: &str, message: &str) -> Refusal {
    (
        status,
        Json(ErrorBody {
            error: code.to_owned(),
            message: message.to_owned(),
        }),
    )
        .into_response()
        .into()
}

pub(crate) fn not_found(what: &str) -> Refusal {
    refuse(
        StatusCode::NOT_FOUND,
        "not_found",
        &format!("no such {what}"),
    )
}

pub(crate) fn forbidden(message: &str) -> Refusal {
    refuse(StatusCode::FORBIDDEN, "forbidden", message)
}

/// The caller must act as the home's person: the owner token, a session or a paired phone. A
/// machine's token does only what it is for.
pub(crate) fn require_owner(principal: &Principal) -> Result<(), Refusal> {
    if principal.is_owner() {
        Ok(())
    } else {
        Err(forbidden("only the home's owner may do this"))
    }
}

/// The store failed for a reason the caller cannot fix: logged here, said as nothing to probe.
pub(crate) fn internal(error: &StoreError) -> Refusal {
    tracing::error!(%error, "a request failed");
    refuse(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal",
        "internal error",
    )
}

/// What a store failure the caller caused is told as, with what it needs to fix it; the rest are
/// [`internal`].
pub(crate) fn store_failure(error: &StoreError) -> Refusal {
    match error {
        StoreError::InvalidName(_) => {
            refuse(StatusCode::BAD_REQUEST, "invalid_input", &error.to_string())
        }
        StoreError::TenantBusy(_) => refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "busy",
            "this workspace is busy: try again shortly",
        ),
        other => internal(other),
    }
}

/// 429, with how long to wait.
#[cfg(feature = "public-artifacts")]
pub(crate) fn too_many(wait: Duration) -> Refusal {
    let mut response = refuse(
        StatusCode::TOO_MANY_REQUESTS,
        "too_many_attempts",
        "too many attempts, try again later",
    )
    .into_response();
    if let Ok(seconds) = wait.as_secs().max(1).to_string().parse() {
        response.headers_mut().insert(RETRY_AFTER, seconds);
    }
    response.into()
}

/// Spends one unit of `key`, or answers 429.
#[cfg(feature = "public-artifacts")]
pub(crate) async fn throttle(app: &AppState, key: &str, limit: Limit) -> Result<(), Refusal> {
    match app.limiter.take(key, limit).await {
        Verdict::Allowed => Ok(()),
        Verdict::Limited { retry_after } => Err(too_many(retry_after)),
    }
}

/// The context of the caller's tenant.
pub(crate) async fn tenant_ctx(app: &AppState, tenant: &TenantId) -> Result<TenantCtx, Refusal> {
    app.db
        .tenant(tenant.clone())
        .await
        .map_err(|e| internal(&e))
}

/// The routes that belong to no domain: the health check, who the token is, and signing out.
pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        .route("/v1/me", get(me))
        .merge(
            Router::new()
                .route("/v1/auth/logout", post(auth::logout))
                .layer(DefaultBodyLimit::max(MAX_SMALL_BODY)),
        )
}

const fn gateway_mode() -> GatewayMode {
    #[cfg(feature = "local")]
    {
        GatewayMode::Local
    }
    #[cfg(not(feature = "local"))]
    {
        GatewayMode::Server
    }
}

/// `200` while the database answers, `503` when it does not, so a load balancer or an
/// orchestrator takes the instance out of rotation.
async fn health(State(state): State<AppState>) -> impl IntoResponse {
    let (status, body) = if state.db.health().is_up().await {
        (
            StatusCode::OK,
            Json(GatewayHealth {
                status: "ok".to_owned(),
                database: "up".to_owned(),
                mode: gateway_mode(),
            }),
        )
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(GatewayHealth {
                status: "unavailable".to_owned(),
                database: "down".to_owned(),
                mode: gateway_mode(),
            }),
        )
    };
    (status, body).into_response()
}

/// The home the token opens, for a client to check what it holds.
async fn me(principal: Principal) -> Json<Me> {
    let (kind, subject) = match &principal.subject {
        Subject::Owner => ("owner", None),
        Subject::Session => ("session", None),
        Subject::Machine(id) => ("machine", Some(id.to_string())),
        Subject::Device(id) => ("device", Some(id.to_string())),
    };
    Json(Me {
        tenant: principal.tenant.to_string(),
        kind: kind.to_owned(),
        subject,
    })
}
