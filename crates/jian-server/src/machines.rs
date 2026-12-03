//! The computers an agent works on: the machines that connect to the gateway and the tasks sent to
//! them, the gateway's own machine, the browser and the screen the agent drives, and the
//! pointer that shows where it is working.

pub(crate) mod browser_tools;
#[cfg(any(feature = "computer-use", feature = "machines"))]
pub(crate) mod computer_tools;
#[cfg(feature = "machines")]
pub(crate) mod exec;
#[cfg(feature = "machines")]
pub(crate) mod hub;
pub(crate) mod pointer;
#[cfg(feature = "machines")]
pub(crate) mod thread_machine;
pub(crate) mod tool;
#[cfg(feature = "machines")]
pub(crate) mod worker_ws;

use axum::Router;
#[cfg(feature = "machines")]
use axum::routing;

use crate::AppState;

/// The machines' routes: the worker's socket, and choosing a thread's machine. Without the
/// `machines` capability there are none.
pub(crate) fn routes() -> Router<AppState> {
    let router = Router::new();
    #[cfg(feature = "machines")]
    let router = router
        .route(
            jian_protocol::machine::CONNECT_PATH,
            routing::get(worker_ws::connect),
        )
        .route(
            "/v1/threads/{id}/agents/{agent_id}/machine",
            routing::put(thread_machine::put),
        );
    router
}
