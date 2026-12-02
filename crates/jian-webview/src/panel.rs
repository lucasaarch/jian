//! A conversation's browser as the person has it in front of them: the tabs its agent reads, in a
//! window of the app's.
//!
//! What is not `async` is called on the thread that runs the windows. A conversation is known by the
//! name the gateway opens its page by ([`jian_browser::Browser::open_named`]): its agent and its
//! thread, with a `/` between them.

use std::ffi::c_void;
use std::path::Path;

use tokio::sync::oneshot;

pub use crate::cookies::{Cookie, Source};
pub use crate::places::{Offered, Place};
use crate::{cookies, downloads, mac, tabs};

/// A tab, as it is told beside its page.
pub struct TabState {
    /// What it is known by among the others.
    pub id: u64,
    /// Where it is; empty before it was anywhere.
    pub url: String,
    /// What it is called.
    pub title: String,
    /// Whether it is on its way to somewhere.
    pub loading: bool,
    /// Whether it is the one the agent works in.
    pub agent: bool,
}

/// How a file that a page brings is doing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Fetched {
    /// It is on its way.
    Going,
    /// It is in the person's downloads.
    Done,
    /// It did not come, and why.
    Failed(String),
    /// The person ended it.
    Cancelled,
}

/// A file that a page brings into the person's downloads.
pub struct Download {
    /// What it is known by among the others.
    pub id: u64,
    /// What it is called there; empty until that is known.
    pub name: String,
    /// How much of it there is, in bytes, while it is on its way.
    pub received: u64,
    /// How much there will be, when the site says.
    pub total: Option<u64>,
    /// How it is doing.
    pub state: Fetched,
}

/// What is said of a conversation's browser.
#[derive(Default)]
pub struct State {
    /// In the order they were opened.
    pub tabs: Vec<TabState>,
    /// The one in front.
    pub active: Option<u64>,
    /// Whether there is somewhere to go back to.
    pub back: bool,
    /// Whether there is somewhere to go forward to.
    pub forward: bool,
    /// Whether it is one of the favorites.
    pub favorite: bool,
    /// Why it could not be opened.
    pub error: Option<String>,
}

/// What a person does to the page in front besides using it.
#[derive(Clone, Copy)]
pub enum Act {
    /// To where it was before.
    Back,
    /// To where it was before that.
    Forward,
    /// Loads it again.
    Reload,
    /// Loads it again, with nothing of what is kept of it.
    ReloadAll,
    /// Ends what it is loading.
    Stop,
}

/// What is thrown away of an agent's browser.
#[derive(Clone, Copy)]
pub enum Clear {
    /// The recent pages.
    History,
    /// The logins, and what else sites keep.
    Cookies,
    /// What is kept to load sites faster.
    Cache,
}

/// Where the tabs, the recent pages and the favorites are kept, and the folder downloads go to.
/// Before anything else here.
pub fn start(file: &Path, folder: &Path) {
    tabs::start(file);
    downloads::start(folder);
}

/// What there is to say of the conversation's browser.
#[must_use]
pub fn state(name: &str) -> State {
    tabs::state(name)
}

/// A new tab, in front.
pub fn new_tab(name: &str) -> u64 {
    tabs::new_tab(name)
}

/// Brings a tab to the front.
pub fn select(name: &str, tab: u64) {
    tabs::select(name, tab);
}

/// Closes a tab.
pub fn close(name: &str, tab: u64) {
    tabs::close(name, tab);
}

/// Opens the tab that was closed last, in front. `false` when none was.
pub fn reopen(name: &str) -> bool {
    tabs::reopen(name)
}

/// What the agent's pages brought, the last one first.
#[must_use]
pub fn fetched(name: &str) -> Vec<Download> {
    downloads::told(tabs::agent_of(name))
}

/// Ends a download that goes on.
pub fn cancel_download(id: u64) {
    downloads::cancel(id);
}

/// Opens a file that was downloaded. `false` when it is not there any more.
#[must_use]
pub fn open_download(id: u64) -> bool {
    downloads::open(id)
}

/// Shows a file that was downloaded where it is. `false` when it is not there any more.
#[must_use]
pub fn reveal_download(id: u64) -> bool {
    downloads::reveal(id)
}

/// Takes the downloads that ended out of the list. The files stay.
pub fn forget_downloads(name: &str) {
    downloads::forget(tabs::agent_of(name));
}

/// Sends the tab in front somewhere, and makes one when there is none. `false` for what is no web
/// address.
#[must_use]
pub fn go(name: &str, url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
        && tabs::go(name, url)
}

/// Does `act` to the page in front.
pub fn act(name: &str, act: Act) {
    tabs::act(name, act);
}

/// Shows the conversation's page in `window`, and takes away any other that is shown. `at` is its
/// left, top, width and height from the window's top left, in points. `under` what else is in the
/// window, which is drawn over it.
///
/// # Safety
/// `window` is an `NSWindow` that is alive.
pub unsafe fn show(name: &str, window: *mut c_void, at: [f64; 4], under: bool) {
    // SAFETY: the caller's.
    unsafe { tabs::show(name, window, at, under) }
}

/// Takes away the page that is shown. It goes on, where nobody sees it.
pub fn hide() {
    tabs::hide();
}

/// What a new tab of it offers.
#[must_use]
pub fn offered(name: &str) -> Offered {
    tabs::offered(name)
}

/// Makes the page in front a favorite, or no longer one.
pub fn set_front_favorite(name: &str, on: bool) {
    let state = tabs::state(name);
    let front = state
        .tabs
        .into_iter()
        .find(|tab| Some(tab.id) == state.active);
    if let Some(tab) = front {
        set_favorite(name, &tab.url, &tab.title, on);
    }
}

/// Makes a page a favorite, or no longer one.
pub fn set_favorite(name: &str, url: &str, title: &str, on: bool) {
    let web = url::Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https"));
    if web || !on {
        tabs::set_favorite(name, url, title, on);
    }
}

/// Where the tip of the agent's pointer is over the page in front, from its top left, when it is there.
#[must_use]
pub fn pointer(name: &str) -> Option<(f64, f64)> {
    tabs::front(name)?.pointer_tip()
}

/// Takes a page out of the recent ones.
pub fn forget(name: &str, url: &str) {
    tabs::forget(name, url);
}

/// The page in front as it looks now, as a PNG.
pub async fn picture(name: String) -> Option<Vec<u8>> {
    let (reply, answer) = oneshot::channel();
    mac::on_main(move || {
        if let Some(page) = tabs::front(&name) {
            mac::draw(&page, None, reply);
        }
    });
    answer.await.ok()?.ok()
}

/// Puts a picture of the page in front where the person can paste it from. Whether it could.
pub async fn copy_picture(name: String) -> bool {
    let Some(png) = picture(name).await else {
        return false;
    };
    let (reply, answer) = oneshot::channel();
    mac::on_main(move || {
        let _ = reply.send(mac::copy_png(&png));
    });
    answer.await.unwrap_or(false)
}

/// Throws something away, of all the conversations of the agent.
pub async fn clear(name: String, what: Clear) {
    let (reply, answer) = oneshot::channel();
    mac::on_main(move || match what {
        Clear::History => {
            tabs::clear_recents(&name);
            let _ = reply.send(());
        }
        Clear::Cookies | Clear::Cache => mac::clear(&name, matches!(what, Clear::Cookies), reply),
    });
    let _ = answer.await;
}

/// The browsers on this computer that cookies can be brought from.
#[must_use]
pub fn sources() -> Vec<Source> {
    cookies::sources()
}

/// Brings the cookies of a browser into the agent's, all of them or those of one site. How many
/// came, and how many could not. It asks the keychain, which asks the person and waits.
///
/// # Errors
/// Why not, for the person.
pub async fn import(
    name: String,
    source: String,
    site: Option<String>,
) -> Result<(usize, usize), String> {
    let read = tokio::task::spawn_blocking(move || cookies::read(&source)).await;
    let mut cookies = read.map_err(|error| error.to_string())??;
    if let Some(site) = site {
        cookies.retain(|cookie| cookies::belongs(&cookie.host, &site));
    }
    bring(name, cookies).await
}

/// Puts cookies among the agent's. How many it took, and how many it would not.
///
/// # Errors
/// Why not, for the person.
pub async fn bring(name: String, cookies: Vec<Cookie>) -> Result<(usize, usize), String> {
    let (reply, answer) = oneshot::channel();
    mac::on_main(move || mac::set_cookies(&name, &cookies, reply));
    answer
        .await
        .map_err(|_| "The cookies could not be brought.".to_owned())
}

/// Calls `pressed` with each key that is pressed with Command in the app: the key, whether Shift was
/// down, and whether it is a page that has the keys, which would otherwise have it. `true` from it
/// takes the key.
pub fn on_keys(pressed: impl Fn(&str, bool, bool) -> bool + 'static) {
    mac::on_keys(pressed);
}
