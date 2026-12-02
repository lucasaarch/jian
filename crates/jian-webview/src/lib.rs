//! The agent's browser of the desktop app: the system's own web view, in no window anyone sees.
//!
//! `WebKit` on macOS and Linux and `WebView2` on Windows, which the system brings and keeps up to
//! date. There is no program to carry or start: a page's scripts run in a process of the system's,
//! apart from the app.
//!
//! It implements `jian-browser`'s traits, so the runs and the tools do not know it from the others.
//! It reaches any network, and is therefore not for a gateway that serves more than its owner.
//!
//! A web view lives on the thread that runs the app's windows, and only there. The gateway is on
//! others: it names a page by its number, sends what to do to that thread, and waits for the answer
//! no longer than it would for any other engine. Nothing here waits on that thread for the gateway.

#[cfg(target_os = "macos")]
mod cookies;
#[cfg(target_os = "macos")]
mod downloads;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
pub mod panel;
#[cfg(target_os = "macos")]
mod places;
#[cfg(target_os = "macos")]
mod pointer;
mod session;
#[cfg(target_os = "macos")]
mod tabs;
#[cfg(windows)]
mod win;

use std::path::Path;
use std::sync::Arc;

use jian_browser::Browser;
use tokio_util::sync::CancellationToken;

/// The system's web view as a browser. Called on the thread that runs the app's windows, whose loop
/// must run for a page to open.
///
/// `stop` ends what is waiting on that thread: it is cancelled before the app waits there for the
/// gateway to end. `folder` is for a system whose web view must keep something on disk; it is its
/// alone, and is emptied.
#[must_use]
pub fn browser(stop: CancellationToken, folder: &Path) -> Arc<dyn Browser> {
    #[cfg(windows)]
    win::start(folder);
    #[cfg(not(windows))]
    let _ = folder;
    Arc::new(session::WebView::new(stop))
}

/// Closes every page there is, as the app ends. On the thread that runs its windows, after `stop`:
/// on Linux a page whose script never ends would outlive the app, and go on.
pub fn end() {
    #[cfg(target_os = "linux")]
    linux::end();
    #[cfg(target_os = "macos")]
    mac::end();
    #[cfg(windows)]
    win::end();
}
