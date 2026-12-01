//! The agent's browser of the desktop app: the system's own web view, in no window anyone sees.
//!
//! `WebKit` on macOS and Linux, which the system brings and keeps up to date. There is no program to
//! carry or start: a page's scripts run in a process of the system's, apart from the app. Windows has
//! none here, and the app uses the programs of `jian-browser`.
//!
//! It implements `jian-browser`'s traits, so the runs and the tools do not know it from the others.
//! It reaches any network, and is therefore not for a gateway that serves more than its owner.
//!
//! A web view lives on the thread that runs the app's windows, and only there. The gateway is on
//! others: it names a page by its number, sends what to do to that thread, and waits for the answer
//! no longer than it would for any other engine. Nothing here waits on that thread for the gateway.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod session;

use std::sync::Arc;

use jian_browser::Browser;
use tokio_util::sync::CancellationToken;

/// The system's web view as a browser, where there is one. The app must be running its windows'
/// loop on the main thread for a page to open. `stop` ends what is waiting on that thread: it is
/// cancelled before the app waits there for the gateway to end.
#[must_use]
pub fn browser(stop: CancellationToken) -> Option<Arc<dyn Browser>> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        Some(Arc::new(session::WebView::new(stop)))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        drop(stop);
        None
    }
}
