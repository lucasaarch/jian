//! The people an agent knows, and the tools that let it tell them apart: the routes that manage
//! them and the identity requests that link a stranger to a person.

pub(crate) mod routes;
pub(crate) mod tools;

use axum::extract::DefaultBodyLimit;
use axum::{Router, routing};

use crate::AppState;
use crate::http::MAX_SMALL_BODY;

/// The people's routes, and the requests that link an address to one.
pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/v1/agents/{id}/people",
            routing::get(routes::list).post(routes::create),
        )
        .route(
            "/v1/agents/{id}/people/{person}",
            routing::get(routes::get)
                .patch(routes::update)
                .delete(routes::delete),
        )
        .route(
            "/v1/agents/{id}/people/{person}/identities",
            routing::post(routes::add_identity),
        )
        .route(
            "/v1/agents/{id}/people/{person}/identities/{channel}/{address}",
            routing::delete(routes::remove_identity),
        )
        .route(
            "/v1/agents/{id}/identity-requests",
            routing::get(routes::requests),
        )
        .route(
            "/v1/agents/{id}/identity-requests/{request}/confirm",
            routing::post(routes::confirm),
        )
        .route(
            "/v1/agents/{id}/identity-requests/{request}/decline",
            routing::post(routes::decline),
        )
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY))
}
