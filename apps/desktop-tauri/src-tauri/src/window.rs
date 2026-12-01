//! The app's one window, which is hidden when it is closed.

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Window};

/// The window's label.
pub const MAIN: &str = "main";
/// What the app is opened with when nobody opened it, and it stays in the background.
pub const HIDDEN: &str = "--hidden";
/// Tells the panel the window was closed for the first time, and is still there for it to say
/// what closing does.
const FIRST_CLOSE: &str = "first-close";
/// There once the person was told.
const TOLD: &str = "told-it-keeps-running";

/// Whether the page has drawn itself once.
#[derive(Default)]
pub struct Drawn(AtomicBool);

pub fn show(app: &AppHandle) {
    // A window in full screen was hidden with the whole app.
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn hide(window: &Window) {
    // Alone, a window in full screen would leave an empty space where it was.
    #[cfg(target_os = "macos")]
    if window.is_fullscreen().unwrap_or(false) {
        let _ = window.app_handle().hide();
        return;
    }
    let _ = window.hide();
}

/// What closing the window does: it goes, and the app stays. Where there is nothing left to bring
/// it back or to quit with, the app goes too.
pub fn close(window: &Window) {
    let app = window.app_handle();
    if app.tray_by_id(crate::tray::ID).is_none() {
        app.exit(0);
    } else if tell_once(app) {
        let _ = window.emit_to(MAIN, FIRST_CLOSE, ());
    } else {
        hide(window);
    }
}

/// Whether the person is yet to be told, which is written down as done before it is: a page that
/// does not answer keeps the window open once and not for ever.
fn tell_once(app: &AppHandle) -> bool {
    let Ok(folder) = app.path().app_config_dir() else {
        return false;
    };
    let _ = fs::create_dir_all(&folder);
    fs::File::create_new(folder.join(TOLD)).is_ok()
}

/// The page is drawn: the window is shown, unless the app was opened in the background or the page
/// only drew itself again.
#[tauri::command]
pub fn drawn(window: WebviewWindow, drawn: tauri::State<'_, Drawn>) {
    let again = drawn.0.swap(true, Ordering::SeqCst);
    if !again && !std::env::args().any(|arg| arg == HIDDEN) {
        let _ = window.show();
    }
}

#[tauri::command]
pub fn quit(app: AppHandle) {
    app.exit(0);
}
