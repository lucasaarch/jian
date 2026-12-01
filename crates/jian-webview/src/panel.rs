//! An agent's page as the person has it in front of them: the same one, in a window of the app's.
//!
//! Everything here is called on the thread that runs the windows, but for [`picture`]. A page is
//! known by the name the gateway opens it by ([`jian_browser::Browser::open_named`]).

use std::ffi::c_void;

use crate::mac as system;

/// What is said of a page beside it.
pub struct State {
    /// Where it is; empty before it was anywhere.
    pub url: String,
    /// What it is called.
    pub title: String,
    /// Whether it is on its way to somewhere.
    pub loading: bool,
    /// Whether there is somewhere to go back to.
    pub back: bool,
    /// Whether there is somewhere to go forward to.
    pub forward: bool,
}

/// What a person does to a page besides using it.
#[derive(Clone, Copy)]
pub enum Act {
    /// To where it was before.
    Back,
    /// To where it was before that.
    Forward,
    /// Loads it again.
    Reload,
    /// Ends what it is loading.
    Stop,
}

/// What there is to say of the page of that name, when there is one.
#[must_use]
pub fn state(name: &str) -> Option<State> {
    system::state(name)
}

/// Sends the page somewhere, and makes it when there is none. `false` for what is no web address.
#[must_use]
pub fn go(name: &str, url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
        && system::go(name, url)
}

/// Does `act` to the page.
pub fn act(name: &str, act: Act) {
    system::act(name, act);
}

/// Shows the page in `window`, and takes away any other that is shown. `at` is its left, top,
/// width and height from the window's top left, in points. `false` when there is no such page.
///
/// # Safety
/// `window` is an `NSWindow` that is alive.
#[must_use]
pub unsafe fn show(name: &str, window: *mut c_void, at: [f64; 4]) -> bool {
    // SAFETY: the caller's.
    unsafe { system::show(name, window, at) }
}

/// Takes away the page that is shown. It goes on, where nobody sees it.
pub fn hide() {
    system::hide();
}

/// The page as it looks now, as a PNG, for what is to be drawn over it. From any thread.
pub async fn picture(name: String) -> Option<Vec<u8>> {
    let (reply, answer) = tokio::sync::oneshot::channel();
    system::on_main(move || system::picture(&name, reply));
    answer.await.ok()?.ok()
}
