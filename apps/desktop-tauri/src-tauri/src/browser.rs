//! The page of a conversation beside it: what the panel asks of the one its agent reads.
//!
//! A command that is not `async` runs on the thread of the windows, which is where the pages are.
//! Only macOS shows them for now; elsewhere there is never one to show.

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub struct PageState {
    url: String,
    title: String,
    loading: bool,
    can_go_back: bool,
    can_go_forward: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PageAct {
    Back,
    Forward,
    Reload,
    Stop,
}

#[derive(Deserialize)]
pub struct Place {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
}

/// What there is to say of the page, when there is one.
#[tauri::command]
pub fn page_state(page: &str) -> Option<PageState> {
    #[cfg(target_os = "macos")]
    return jian_webview::panel::state(page).map(|state| PageState {
        url: state.url,
        title: state.title,
        loading: state.loading,
        can_go_back: state.back,
        can_go_forward: state.forward,
    });
    #[cfg(not(target_os = "macos"))]
    {
        let _ = page;
        None
    }
}

/// Sends the page somewhere, and makes it when there is none. Whether it could.
#[tauri::command]
pub fn page_go(page: &str, url: &str) -> bool {
    #[cfg(target_os = "macos")]
    return jian_webview::panel::go(page, url);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (page, url);
        false
    }
}

#[tauri::command]
pub fn page_act(page: &str, act: PageAct) {
    #[cfg(target_os = "macos")]
    {
        use jian_webview::panel::{Act, act as to};
        to(
            page,
            match act {
                PageAct::Back => Act::Back,
                PageAct::Forward => Act::Forward,
                PageAct::Reload => Act::Reload,
                PageAct::Stop => Act::Stop,
            },
        );
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (page, act);
}

/// Shows the page over that part of the window. Whether there is one.
#[tauri::command]
pub fn page_show(window: WebviewWindow, page: &str, at: Place) -> bool {
    let at = [at.left, at.top, at.width, at.height];
    #[cfg(target_os = "macos")]
    {
        let Ok(window) = window.ns_window() else {
            return false;
        };
        // SAFETY: the window that asked, which is alive while it is answered.
        unsafe { jian_webview::panel::show(page, window, at) }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, page, at);
        false
    }
}

#[tauri::command]
pub fn page_hide() {
    #[cfg(target_os = "macos")]
    jian_webview::panel::hide();
}

/// The page as it looks, as a `data:` address, to stand in for it under what is drawn over it.
#[tauri::command]
pub async fn page_picture(page: String) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        use base64::Engine as _;
        let png = jian_webview::panel::picture(page).await?;
        let png = base64::engine::general_purpose::STANDARD.encode(png);
        Some(format!("data:image/png;base64,{png}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = page;
        None
    }
}
