//! How the gateway reaches model providers on a home's behalf: the accounts and their sign-in,
//! the models each offers, an agent's model, and what the runs have used.

pub(crate) mod access;
pub(crate) mod account_models;
pub(crate) mod agent_model;
pub(crate) mod providers;
pub(crate) mod sign_in;
pub(crate) mod usage;

use axum::extract::DefaultBodyLimit;
use axum::{Router, routing};

use crate::AppState;
use crate::http::MAX_SMALL_BODY;

/// The routes of the providers, the sign-in to them, the agent's model and the usage.
pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/v1/providers",
            routing::get(providers::list).post(providers::create),
        )
        .route("/v1/providers/models", routing::get(providers::catalog))
        .route(
            "/v1/providers/{provider}/sign-in/start",
            routing::post(sign_in::start),
        )
        .route(
            "/v1/providers/{provider}/sign-in/complete",
            routing::post(sign_in::complete),
        )
        .route(
            "/v1/providers/{provider}/sign-in/device/start",
            routing::post(sign_in::start_device),
        )
        .route(
            "/v1/providers/{provider}/sign-in/device/{id}",
            routing::get(sign_in::device_status),
        )
        .route("/v1/providers/{id}", routing::patch(providers::update))
        .route(
            "/v1/providers/{id}/activate",
            routing::post(providers::activate),
        )
        .route(
            "/v1/providers/{id}/revoke",
            routing::post(providers::revoke),
        )
        .route("/v1/providers/{id}/usage", routing::get(providers::usage))
        .route(
            "/v1/agents/{id}/model",
            routing::get(agent_model::get).put(agent_model::put),
        )
        .route("/v1/usage", routing::get(usage::get))
        .route("/v1/usage/daily", routing::get(usage::daily))
        .route("/v1/threads/{id}/context", routing::get(usage::context))
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY))
}
