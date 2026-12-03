//! What agents leave for the person while they look at something else, told by the system.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::runs::{Left, Told};
use crate::window;

/// Tells the panel which conversation was asked for.
const OPEN: &str = "open-thread";
/// There once the person wants none.
const OFF: &str = "notifications-off";

/// A conversation of an agent, as the panel is told of one.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Place {
    agent_id: String,
    thread_id: String,
}

/// The panel heard a run end, and says what it left: `kind` is `said`, `asked` or `failed`. Told
/// only when the person wants notices and does not have the window before them.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn run_ended(
    app: AppHandle,
    told: State<Mutex<Told>>,
    run_id: String,
    agent_id: String,
    name: String,
    thread_id: String,
    kind: String,
    text: String,
) {
    let Some(left) = Left::from_panel(&kind, text) else {
        return;
    };
    let Ok(mut told) = told.lock() else { return };
    if told.should_tell(&run_id, wanted(&app), in_front(&app)) {
        let place = Place {
            agent_id,
            thread_id,
        };
        tauri::async_runtime::spawn(tell(app.clone(), place, name, left.said()));
    }
}

/// Whether the person has the window before them: what is left there is seen, or marked unread.
fn in_front(app: &AppHandle) -> bool {
    app.get_webview_window(window::MAIN).is_some_and(|window| {
        window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false)
    })
}

async fn tell(app: AppHandle, place: Place, name: String, text: String) {
    if native::tell(&app, &place.thread_id, &name, &text).await {
        window::show(&app);
        let _ = app.emit_to(window::MAIN, OPEN, place);
    }
}

fn off(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join(OFF))
}

fn wanted(app: &AppHandle) -> bool {
    off(app).is_some_and(|off| !off.exists())
}

/// Whether notices are told: the person wants them, and the system lets the app.
#[tauri::command]
pub async fn notifies(app: AppHandle) -> bool {
    wanted(&app) && !native::denied().await
}

/// Has notices told or not. That the system does not let the app is the error.
#[tauri::command]
pub async fn set_notifies(app: AppHandle, on: bool) -> Result<(), String> {
    let off = off(&app).ok_or("there is no place to keep it")?;
    if !on {
        if let Some(folder) = off.parent() {
            fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        }
        return fs::write(off, "").map_err(|e| e.to_string());
    }
    if off.exists() {
        fs::remove_file(off).map_err(|e| e.to_string())?;
    }
    native::ask().await;
    if native::denied().await {
        Err("Notifications of Jian are off in the system's settings.".to_owned())
    } else {
        Ok(())
    }
}

/// Asks the system to let the app, the first time an agent is put to work and not before there is
/// anything to tell. Once it has an answer the system does not ask the person again.
pub fn ask(app: &AppHandle) {
    if wanted(app) {
        tauri::async_runtime::spawn(native::ask());
    }
}

/// The person is in the app: what was told of it is of no more use.
pub fn clear() {
    native::clear();
}

#[cfg(target_os = "macos")]
mod native {
    use std::collections::HashSet;
    use std::sync::{LazyLock, Mutex};
    use std::time::Duration;

    use mac_usernotifications as un;

    /// Ones the system still shows, by the conversation they are of.
    static SHOWN: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);
    /// How long one is waited on to be opened. Without an end the library asks the system twice a
    /// second whether it is still there.
    const KEPT: Duration = Duration::from_hours(24);
    /// How many times, this far apart, it is looked whether the person answered the system.
    const ASKED_FOR: u32 = 60;
    const EACH: Duration = Duration::from_secs(2);

    /// Shows it in place of the one before of its conversation. Whether the person opened it.
    pub async fn tell(_: &tauri::AppHandle, thread: &str, title: &str, text: &str) -> bool {
        if un::check_bundle().is_err() {
            #[cfg(debug_assertions)]
            unbundled(title, text);
            return false;
        }
        if !let_in().await {
            return false;
        }
        let sent = un::Notification::new()
            .id(thread)
            .thread_id(thread)
            .title(title)
            .message(text)
            .default_sound()
            .timeout(KEPT)
            .send()
            .await;
        let handle = match sent {
            Ok(handle) => handle,
            Err(error) => {
                tracing::debug!(%error, "a notice was not shown");
                return false;
            }
        };
        if let Ok(mut shown) = SHOWN.lock() {
            shown.insert(thread.to_owned());
        }
        handle
            .response()
            .await
            .is_ok_and(|response| response.is_default_action())
    }

    /// The system shows nothing of a program that is no app, as one under development is not: it
    /// is shown as a script's, which cannot be opened.
    #[cfg(debug_assertions)]
    fn unbundled(title: &str, text: &str) {
        let _ = std::process::Command::new("/usr/bin/osascript")
            .args(["-e", "on run argv"])
            .args([
                "-e",
                "display notification (item 2 of argv) with title (item 1 of argv)",
            ])
            .args(["-e", "end run", "--", title, text])
            .spawn()
            .map(|mut script| std::thread::spawn(move || script.wait()));
    }

    /// Asks the person, if they were not. The answer is not waited for: the system says no at once
    /// and shows them the question meanwhile.
    pub async fn ask() {
        if let Err(error) = un::request_auth().await {
            tracing::debug!(%error, "the system was not asked whether it shows notices");
        }
    }

    async fn status() -> Option<un::AuthorizationStatus> {
        let settings = un::get_notification_settings().await.ok()?;
        Some(settings.authorization_status)
    }

    pub async fn denied() -> bool {
        status().await == Some(un::AuthorizationStatus::Denied)
    }

    /// Whether the system shows what it is given. While the person is being asked it throws it
    /// away, so what was to be told waits for them a while.
    async fn let_in() -> bool {
        for _ in 0..ASKED_FOR {
            match status().await {
                Some(un::AuthorizationStatus::NotDetermined) => ask().await,
                Some(un::AuthorizationStatus::Denied) | None => return false,
                Some(_) => return true,
            }
            tokio::time::sleep(EACH).await;
        }
        false
    }

    pub fn clear() {
        let shown = SHOWN.lock().map(|mut shown| std::mem::take(&mut *shown));
        for thread in shown.unwrap_or_default() {
            tauri::async_runtime::spawn(un::close_delivered(&thread));
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use notify_rust::{Notification, NotificationResponse};

    /// Shows it. Whether the person opened it.
    pub async fn tell(app: &tauri::AppHandle, _: &str, title: &str, text: &str) -> bool {
        let mut notice = Notification::new();
        notice
            .summary(title)
            .body(&escaped(text))
            .action("default", "Open");
        // The name of an app that is not installed is known to no system.
        #[cfg(all(windows, not(debug_assertions)))]
        notice.app_id(&app.config().identifier);
        #[cfg(not(windows))]
        notice.appname("Jian").icon(&app.config().identifier);
        let _ = app;
        // What waits for the person holds a thread, which is no thread of the runtime's.
        let (opened, hears) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || match notice.show() {
            Ok(handle) => {
                let _ = handle.wait_for_response(move |response: &NotificationResponse| {
                    let by_the_person = matches!(
                        response,
                        NotificationResponse::Default | NotificationResponse::Action(_)
                    );
                    let _ = opened.send(by_the_person);
                });
            }
            Err(error) => tracing::debug!(%error, "a notice was not shown"),
        });
        hears.await.unwrap_or(false)
    }

    /// The body of a notice is markup on Linux.
    fn escaped(text: &str) -> String {
        if cfg!(windows) {
            text.to_owned()
        } else {
            text.replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
        }
    }

    pub async fn ask() {}

    pub async fn denied() -> bool {
        false
    }

    pub fn clear() {}
}
