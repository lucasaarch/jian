//! The computers an agent works on: the machines that connect to the gateway and the tasks sent to
//! them, the gateway's own machine, the browser, the screens of connected machines the agent
//! drives, and the pointer that shows where it is working.

pub(crate) mod browser_tools;
pub(crate) mod computer_tools;
pub(crate) mod exec;
pub(crate) mod hub;
pub(crate) mod pointer;
mod plugin_package;
pub(crate) mod thread_machine;
pub(crate) mod tool;
pub(crate) mod worker_ws;

use axum::Router;
use axum::routing;

use crate::AppState;

/// The machines' routes: the worker's socket, and choosing a thread's machine.
pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            jian_protocol::machine::CONNECT_PATH,
            routing::get(worker_ws::connect),
        )
        .route(
            "/v1/machines/plugin-packages/{install}/{commit}",
            routing::get(plugin_package::get),
        )
        .route(
            "/v1/threads/{id}/agents/{agent_id}/machine",
            routing::put(thread_machine::put),
        )
}
