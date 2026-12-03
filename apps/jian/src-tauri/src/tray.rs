//! Where the app is while its window is hidden, and what it keeps doing meanwhile.

use std::panic::AssertUnwindSafe;

use jian_server_bin::desktop::WorkingWatch;
use keepawake::KeepAwake;
use tauri::AppHandle;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

/// The tray icon's id.
pub const ID: &str = "main";

/// Puts the icon there, and follows `working` from then on. A system with no place for the icon
/// does without it: on Linux the library that draws it panics where it is not installed.
pub fn start(app: &AppHandle, working: WorkingWatch) -> tauri::Result<()> {
    let status = MenuItem::new(app, said(0), false, None::<&str>)?;
    match std::panic::catch_unwind(AssertUnwindSafe(|| build(app, &status))) {
        Ok(built) => built?,
        Err(_) => tracing::warn!("there is no tray here; closing the window quits"),
    }
    std::thread::Builder::new()
        .name("jian-working".into())
        .spawn({
            let app = app.clone();
            move || tauri::async_runtime::block_on(follow(app, status, working))
        })?;
    Ok(())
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

fn said(agents: usize) -> String {
    match agents {
        0 => "No agent is working".to_owned(),
        1 => "1 agent is working".to_owned(),
        more => format!("{more} agents are working"),
    }
}

/// Says who is at work and, while anybody is, keeps the computer from sleeping by itself. In a
/// thread of its own: on Windows what keeps it awake belongs to the thread that asked.
async fn follow(app: AppHandle, status: MenuItem<tauri::Wry>, mut working: WorkingWatch) {
    let mut awake: Option<KeepAwake> = None;
    let mut agents = 0;
    loop {
        let before = agents;
        agents = working.agents();
        if before == 0 && agents > 0 {
            crate::notices::ask(&app);
        }
        let _ = status.set_text(said(agents));
        if agents == 0 {
            awake = None;
        } else if awake.is_none() {
            awake = stay_awake();
        }
        if !working.changed().await {
            return;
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
