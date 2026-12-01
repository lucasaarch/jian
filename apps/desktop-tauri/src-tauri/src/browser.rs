//! The browser of a conversation beside it: what the panel asks of the pages its agent reads.
//!
//! A command that is not `async` runs on the thread of the windows, which is where the pages are.
//! Only macOS shows them for now; elsewhere there is nothing to show.

#[cfg(target_os = "macos")]
pub use here::*;
#[cfg(not(target_os = "macos"))]
pub use nowhere::*;

#[cfg(target_os = "macos")]
mod here {
    use base64::Engine as _;
    use jian_webview::panel::{self, Act, Clear, Fetched, Offered};
    use serde::{Deserialize, Serialize};
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

    /// Tells the panel of keys of its own that were pressed in a page.
    const KEYS: &str = "browser-keys";
    /// The keys the panel has for itself, with whether Shift goes with each.
    const OURS: [(&str, bool); 7] = [
        ("b", false),
        ("b", true),
        ("t", false),
        ("t", true),
        ("l", false),
        ("r", false),
        (",", false),
    ];

    /// Whether ⌘W closes a tab. The menu has it otherwise, and closes the window.
    static TAKES_CLOSE: AtomicBool = AtomicBool::new(false);

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct TabState {
        id: u64,
        url: String,
        title: String,
        loading: bool,
        agent: bool,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct BrowserState {
        tabs: Vec<TabState>,
        active: Option<u64>,
        can_go_back: bool,
        can_go_forward: bool,
        favorite: bool,
        error: Option<String>,
        downloads: Vec<Download>,
    }

    #[derive(Serialize)]
    pub struct Download {
        id: u64,
        name: String,
        received: u64,
        total: Option<u64>,
        state: &'static str,
        error: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub enum PageAct {
        Back,
        Forward,
        Reload,
        ReloadAll,
        Stop,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub enum Cleared {
        History,
        Cookies,
        Cache,
    }

    #[derive(Deserialize)]
    pub struct Spot {
        left: f64,
        top: f64,
        width: f64,
        height: f64,
    }

    #[derive(Serialize)]
    pub struct CookieSource {
        id: &'static str,
        name: &'static str,
    }

    #[derive(Serialize)]
    pub struct Imported {
        imported: usize,
        refused: usize,
    }

    /// Where the tabs, the recent pages and the favorites are kept, and whose keys are whose.
    pub fn start(app: &AppHandle) -> tauri::Result<()> {
        let path = app.path();
        panel::start(
            &path.app_data_dir()?.join("browser.json"),
            &path.download_dir()?,
        );
        let app = app.clone();
        panel::on_keys(move |key, shift, in_page| {
            let closes = (key, shift) == ("w", false) && TAKES_CLOSE.load(Ordering::Relaxed);
            if !closes && !(in_page && OURS.contains(&(key, shift))) {
                return false;
            }
            // What these lead to is typed in, and the page would go on having the keys.
            if let ("l" | "t", Some(window)) = (key, app.get_webview_window(crate::window::MAIN)) {
                let _ = AsRef::<tauri::Webview>::as_ref(&window).set_focus();
            }
            app.emit(KEYS, (key, shift)).is_ok()
        });
        Ok(())
    }

    /// What there is to say of the conversation's browser.
    #[tauri::command]
    pub fn browser_state(conversation: &str) -> BrowserState {
        let state = panel::state(conversation);
        BrowserState {
            tabs: state
                .tabs
                .into_iter()
                .map(|tab| TabState {
                    id: tab.id,
                    url: tab.url,
                    title: tab.title,
                    loading: tab.loading,
                    agent: tab.agent,
                })
                .collect(),
            active: state.active,
            can_go_back: state.back,
            can_go_forward: state.forward,
            favorite: state.favorite,
            error: state.error,
            downloads: panel::fetched(conversation)
                .into_iter()
                .map(|one| {
                    let (state, error) = match one.state {
                        Fetched::Going => ("going", None),
                        Fetched::Done => ("done", None),
                        Fetched::Failed(why) => ("failed", Some(why)),
                        Fetched::Cancelled => ("cancelled", None),
                    };
                    Download {
                        id: one.id,
                        name: one.name,
                        received: one.received,
                        total: one.total,
                        state,
                        error,
                    }
                })
                .collect(),
        }
    }

    /// Sends the tab in front somewhere, and makes one when there is none. Whether it could.
    #[tauri::command]
    pub fn browser_go(conversation: &str, url: &str) -> bool {
        panel::go(conversation, url)
    }

    #[tauri::command]
    pub fn browser_act(conversation: &str, act: PageAct) {
        let act = match act {
            PageAct::Back => Act::Back,
            PageAct::Forward => Act::Forward,
            PageAct::Reload => Act::Reload,
            PageAct::ReloadAll => Act::ReloadAll,
            PageAct::Stop => Act::Stop,
        };
        panel::act(conversation, act);
    }

    #[tauri::command]
    pub fn browser_new_tab(conversation: &str) -> u64 {
        panel::new_tab(conversation)
    }

    #[tauri::command]
    pub fn browser_select_tab(conversation: &str, tab: u64) {
        panel::select(conversation, tab);
    }

    #[tauri::command]
    pub fn browser_close_tab(conversation: &str, tab: u64) {
        panel::close(conversation, tab);
    }

    #[tauri::command]
    pub fn browser_reopen_tab(conversation: &str) -> bool {
        panel::reopen(conversation)
    }

    /// The panel says when ⌘W closes a tab of it.
    #[tauri::command]
    pub fn browser_take_close(taken: bool) {
        TAKES_CLOSE.store(taken, Ordering::Relaxed);
    }

    #[tauri::command]
    pub fn browser_cancel_download(id: u64) {
        panel::cancel_download(id);
    }

    #[tauri::command]
    pub fn browser_open_download(id: u64) -> bool {
        panel::open_download(id)
    }

    #[tauri::command]
    pub fn browser_reveal_download(id: u64) -> bool {
        panel::reveal_download(id)
    }

    #[tauri::command]
    pub fn browser_forget_downloads(conversation: &str) {
        panel::forget_downloads(conversation);
    }

    /// Shows the page in front over that part of the window.
    #[tauri::command]
    pub fn browser_show(window: WebviewWindow, conversation: &str, at: Spot) {
        if let Ok(window) = window.ns_window() {
            let at = [at.left, at.top, at.width, at.height];
            // SAFETY: the window that asked, which is alive while it is answered.
            unsafe { panel::show(conversation, window, at) };
        }
    }

    #[tauri::command]
    pub fn browser_hide() {
        panel::hide();
    }

    /// The page as it looks, as a `data:` address, to stand in for it under what is drawn over it.
    #[tauri::command]
    pub async fn browser_picture(conversation: String) -> Option<String> {
        let png = panel::picture(conversation).await?;
        let png = base64::engine::general_purpose::STANDARD.encode(png);
        Some(format!("data:image/png;base64,{png}"))
    }

    #[tauri::command]
    pub async fn browser_copy_picture(conversation: String) -> bool {
        panel::copy_picture(conversation).await
    }

    #[tauri::command]
    pub fn browser_places(conversation: &str) -> Offered {
        panel::offered(conversation)
    }

    #[derive(Deserialize)]
    pub struct Page {
        url: String,
        title: String,
    }

    /// Of none, the page in front: as it is, and not as the panel last heard of it.
    #[tauri::command]
    pub fn browser_set_favorite(conversation: &str, place: Option<Page>, on: bool) {
        match place {
            Some(Page { url, title }) => panel::set_favorite(conversation, &url, &title, on),
            None => panel::set_front_favorite(conversation, on),
        }
    }

    #[tauri::command]
    pub fn browser_forget(conversation: &str, url: &str) {
        panel::forget(conversation, url);
    }

    #[tauri::command]
    pub async fn browser_clear(conversation: String, what: Cleared) {
        let what = match what {
            Cleared::History => Clear::History,
            Cleared::Cookies => Clear::Cookies,
            Cleared::Cache => Clear::Cache,
        };
        panel::clear(conversation, what).await;
    }

    #[tauri::command]
    pub async fn browser_cookie_sources() -> Vec<CookieSource> {
        let found = panel::sources().into_iter();
        found
            .map(|source| CookieSource {
                id: source.id,
                name: source.name,
            })
            .collect()
    }

    /// The person is asked by macOS for the key of the browser's cookies, and this waits.
    #[tauri::command]
    pub async fn browser_import_cookies(
        conversation: String,
        source: String,
        site: Option<String>,
    ) -> Result<Imported, String> {
        let (imported, refused) = panel::import(conversation, source, site).await?;
        Ok(Imported { imported, refused })
    }
}

/// The panel does not ask where there is no browser to show: these are there to be named.
#[cfg(not(target_os = "macos"))]
mod nowhere {
    pub fn start(_app: &tauri::AppHandle) -> tauri::Result<()> {
        Ok(())
    }

    macro_rules! nothing {
        ($($name:ident),*) => {
            $(#[tauri::command]
            pub fn $name() {})*
        };
    }

    nothing!(
        browser_state,
        browser_go,
        browser_act,
        browser_new_tab,
        browser_select_tab,
        browser_close_tab,
        browser_reopen_tab,
        browser_take_close,
        browser_cancel_download,
        browser_open_download,
        browser_reveal_download,
        browser_forget_downloads,
        browser_show,
        browser_hide,
        browser_picture,
        browser_copy_picture,
        browser_places,
        browser_set_favorite,
        browser_forget,
        browser_clear,
        browser_cookie_sources,
        browser_import_cookies
    );
}
