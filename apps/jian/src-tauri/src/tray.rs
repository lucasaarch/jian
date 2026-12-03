//! Where the app is while its window is hidden, and what it keeps doing meanwhile.

use std::panic::AssertUnwindSafe;
use std::sync::mpsc;

use crate::runs::agents_said;
use keepawake::KeepAwake;
use tauri::AppHandle;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

/// The tray icon's id.
pub const ID: &str = "main";

/// Where the panel's count of working agents goes.
pub struct Agents(mpsc::Sender<usize>);

/// Puts the icon there, and follows the count the panel sends from then on. A system with no place
/// for the icon does without it: on Linux the library that draws it panics where it is not
/// installed.
pub fn start(app: &AppHandle) -> tauri::Result<Agents> {
    let status = MenuItem::new(app, agents_said(0), false, None::<&str>)?;
    match std::panic::catch_unwind(AssertUnwindSafe(|| build(app, &status))) {
        Ok(built) => built?,
        Err(_) => tracing::warn!("there is no tray here; closing the window quits"),
    }
    let (send, counts) = mpsc::channel();
    std::thread::Builder::new()
        .name("jian-working".into())
        .spawn({
            let app = app.clone();
            move || follow(&app, &status, &counts)
        })?;
    Ok(Agents(send))
}

/// How many agents are at work, as the panel sees them across the gateway's conversations.
#[tauri::command]
pub fn runs_working(agents: usize, tray: tauri::State<Agents>) {
    // The thread is gone only as the app ends.
    let _ = tray.0.send(agents);
}

fn build(app: &AppHandle, status: &MenuItem<tauri::Wry>) -> tauri::Result<()> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "open", "Open Jian", true, None::<&str>)?,
            status,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Quit Jian", true, None::<&str>)?,
        ],
    )?;
    #[cfg(target_os = "macos")]
    let icon = tauri::include_image!("icons/tray-template.png");
    #[cfg(not(target_os = "macos"))]
    let icon = tauri::include_image!("icons/tray.png");
    TrayIconBuilder::with_id(ID)
        // The menu bar of macOS tints it for light and dark.
        .icon_templated(icon)
        .tooltip("Jian")
        .menu(&menu)
        // As a menu bar does; elsewhere a click opens the window and the other button the menu.
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => crate::window::show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
                && cfg!(not(target_os = "macos"))
            {
                crate::window::show(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Says who is at work and, while anybody is, keeps the computer from sleeping by itself. In a
/// thread of its own: on Windows what keeps it awake belongs to the thread that asked.
fn follow(app: &AppHandle, status: &MenuItem<tauri::Wry>, counts: &mpsc::Receiver<usize>) {
    let mut awake: Option<KeepAwake> = None;
    let mut before = 0;
    for agents in counts {
        if before == 0 && agents > 0 {
            crate::notices::ask(app);
        }
        before = agents;
        let _ = status.set_text(agents_said(agents));
        if agents == 0 {
            awake = None;
        } else if awake.is_none() {
            awake = stay_awake();
        }
    }
}

fn stay_awake() -> Option<KeepAwake> {
    let asked = keepawake::Builder::default()
        .idle(true)
        .reason("An agent is working")
        .app_name("Jian")
        .app_reverse_domain("app.usejian.desktop")
        .create();
    asked
        .inspect_err(|error| tracing::warn!(%error, "the computer may sleep while an agent works"))
        .ok()
}
