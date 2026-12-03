//! The chat channels an agent is reachable on: the connection each account holds, the messages that
//! come in and go out, and the routes that pair, connect and receive for them.

#[cfg(feature = "channels")]
pub(crate) mod connect;
pub(crate) mod hub;
pub(crate) mod intake;
pub mod outbound;
#[cfg(feature = "channel-webhooks")]
pub(crate) mod push;
#[cfg(feature = "channels")]
pub(crate) mod routes;
pub(crate) mod session;
#[cfg(feature = "channel-webhooks")]
pub(crate) mod webhook;

use axum::Router;
#[cfg(feature = "channels")]
use axum::extract::DefaultBodyLimit;
#[cfg(feature = "channels")]
use axum::routing;

use crate::AppState;
#[cfg(feature = "channels")]
use crate::http::MAX_SMALL_BODY;

/// The channels' routes. Without the `channels` capability there are none.
pub(crate) fn routes() -> Router<AppState> {
    let router = Router::new();
    #[cfg(feature = "channels")]
    let router = router.merge(
        Router::new()
            .route(
                "/v1/agents/{id}/channels",
                routing::get(routes::list).post(routes::create),
            )
            .route("/v1/channels/{id}", routing::get(routes::get))
            .route("/v1/channels/{id}/pairing", routing::post(routes::pair))
            .route("/v1/channels/{id}/connect", routing::post(connect::start))
            .route(
                "/v1/public/channel-callback/{kind}",
                routing::get(connect::callback),
            )
            .route(
                "/v1/channels/{id}/disconnect",
                routing::post(routes::disconnect),
            )
            .layer(DefaultBodyLimit::max(MAX_SMALL_BODY)),
    );
    #[cfg(feature = "channel-webhooks")]
    let router = router
        .merge(
            Router::new()
                .route(
                    "/v1/public/channels/{tenant}/{account}/webhook",
                    routing::post(push::receive),
                )
                .layer(DefaultBodyLimit::max(push::MAX_PUSH_BODY)),
        )
        .merge(
            Router::new()
                .route(
                    "/v1/public/channel-events/{kind}",
                    routing::post(webhook::receive),
                )
                .layer(DefaultBodyLimit::max(webhook::MAX_BODY)),
        );
    router
}
