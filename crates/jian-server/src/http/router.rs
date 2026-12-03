//! The gateway's router: every domain's routes merged, and what applies to all of them (the
//! default body limit, the desktop panel's CORS, the local build's origin guard).

use std::time::Duration;

use axum::Router;
use axum::extract::DefaultBodyLimit;
#[cfg(feature = "local")]
use axum::extract::Request;
#[cfg(feature = "local")]
use axum::http::StatusCode;
use axum::http::{HeaderValue, Method, header};
#[cfg(feature = "local")]
use axum::middleware::{self, Next};
#[cfg(feature = "local")]
use axum::response::IntoResponse;
#[cfg(feature = "local")]
use axum::response::Response;
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::{
    AppState, agents, artifacts, channels, connectors, events, http, llm, machines, people,
    projects, runs, schedules, skills, threads,
};

/// The most bytes the body of a route of a few short fields may have.
pub(crate) const MAX_SMALL_BODY: usize = 16 * 1024;

/// The gateway's routes: those in [`ROUTES`](super::route_table::ROUTES).
pub fn router(state: AppState) -> Router {
    router_with(state, Router::new())
}

/// [`router`] with more routes merged in, the extension point for what is not here yet (file
/// upload, OAuth callbacks, webhooks). They get the same [`AppState`] and ask for a
/// [`Principal`](super::auth::Principal) the same way, or leave it out when the caller has no
/// token, as a webhook has none.
pub fn router_with(state: AppState, extra: Router<AppState>) -> Router {
    let router = Router::new()
        .merge(http::routes())
        .merge(llm::routes())
        .merge(agents::routes())
        .merge(people::routes())
        .merge(connectors::routes())
        .merge(skills::routes())
        .merge(projects::routes())
        .merge(artifacts::routes())
        .merge(schedules::routes())
        .merge(channels::routes())
        .merge(threads::routes())
        .merge(runs::routes())
        .merge(events::routes())
        .merge(machines::routes())
        .merge(extra);
    #[cfg(feature = "web-panel")]
    let router = router.merge(http::panel::router());
    #[cfg(feature = "local")]
    let router = router.layer(middleware::from_fn(local_origin_guard));
    router
        // The ceiling for every route not given its own by its domain, so a new route is bounded
        // by default. A domain's own layers sit inside this one and win; an upload route reads
        // its body itself, up to its own limit.
        .layer(DefaultBodyLimit::max(MAX_SMALL_BODY))
        .layer(desktop_cors())
        .with_state(state)
}

/// How long a panel may go without asking again whether it may call a route. Without it a browser
/// asks before almost every request, a round trip more; `WebKit` keeps an answer no longer than
/// this whatever it is told.
const CORS_MAX_AGE: Duration = Duration::from_mins(10);

fn desktop_cors() -> CorsLayer {
    CorsLayer::new()
        .max_age(CORS_MAX_AGE)
        .allow_origin(AllowOrigin::list(desktop_origins()))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
        ])
        .allow_headers([header::ACCEPT, header::AUTHORIZATION, header::CONTENT_TYPE])
        .allow_private_network(true)
}

fn desktop_origins() -> [HeaderValue; 6] {
    [
        HeaderValue::from_static("tauri://localhost"),
        HeaderValue::from_static("http://tauri.localhost"),
        HeaderValue::from_static("https://tauri.localhost"),
        HeaderValue::from_static("http://127.0.0.1:5173"),
        HeaderValue::from_static("http://localhost:5173"),
        HeaderValue::from_static("http://127.0.0.1:4420"),
    ]
}

/// Whether `origin` is one the desktop app's panel is served from.
#[cfg(feature = "local")]
pub(crate) fn desktop_origin(origin: &str) -> bool {
    desktop_origins().iter().any(|trusted| trusted == origin)
}

#[cfg(feature = "local")]
async fn local_origin_guard(request: Request, next: Next) -> Response {
    if let Some(origin) = request.headers().get(header::ORIGIN)
        && !desktop_origins().iter().any(|trusted| trusted == origin)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    next.run(request).await
}
