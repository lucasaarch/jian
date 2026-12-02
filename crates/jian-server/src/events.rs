//! The change feed and the sockets that carry it to clients.

pub(crate) mod announce;
pub(crate) mod bus;
pub(crate) mod client_ws;

use axum::{Router, routing};

use crate::AppState;

/// The client's socket, `/v1/ws`.
pub(crate) fn routes() -> Router<AppState> {
    Router::new().route(
        jian_protocol::client::CLIENT_PATH,
        routing::get(client_ws::connect),
    )
}
