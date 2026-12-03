#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser;
mod computer;
mod gateway;
mod login;
mod notices;
#[cfg(unix)]
mod path;
mod runs;
mod session;
mod session_commands;
mod tray;
mod window;

use jian_server_bin::desktop::Working;
use tauri::{Manager, RunEvent, WindowEvent};

fn main() {
    if computer::helps() {
        return;
    }
    #[cfg(unix)]
    path::take();
    jian_server_bin::desktop::init_observability();
    tauri::Builder::default()
        // Before everything: a second instance ends here, and the one that is there is shown.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|arg| arg == window::HIDDEN) {
                window::show(app);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .arg(window::HIDDEN)
                .build(),
        )
        .manage(window::Drawn::default())
        .manage(session::Store::open())
        .manage(session_commands::Login::default())
        .invoke_handler(tauri::generate_handler![
            jian_app::commands::get_platform,
            jian_app::commands::save_download,
            window::drawn,
            notices::notifies,
            notices::run_ended,
            notices::set_notifies,
            tray::runs_working,
            session_commands::session_current,
            session_commands::session_set_own,
            session_commands::session_sign_in,
            session_commands::session_cancel_sign_in,
            session_commands::session_clear,
            computer::computer_allowed,
            computer::computer_ask,
            browser::browser_state,
            browser::browser_go,
            browser::browser_act,
            browser::browser_new_tab,
            browser::browser_select_tab,
            browser::browser_close_tab,
            browser::browser_reopen_tab,
            browser::browser_take_close,
            browser::browser_cancel_download,
            browser::browser_open_download,
            browser::browser_reveal_download,
            browser::browser_forget_downloads,
            browser::browser_show,
            browser::browser_hide,
            browser::browser_copy_picture,
            browser::browser_places,
            browser::browser_set_favorite,
            browser::browser_forget,
            browser::browser_clear,
            browser::browser_cookie_sources,
            browser::browser_import_cookies
        ])
        .setup(|app| {
            #[cfg(not(target_os = "macos"))]
            if let Some(window) = app.get_webview_window(window::MAIN) {
                window.set_decorations(false)?;
            }

            let working = Working::default();
            app.manage(tray::start(app.handle())?);
            app.manage(std::sync::Mutex::new(runs::Told::default()));
            browser::start(app.handle())?;
            let pages = app.path().app_cache_dir()?.join("pages");
            let computer = computer::make()?;
            computer::start(app.handle(), &computer);
            app.manage(gateway::Gateway::start(working, &pages, computer)?);
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                window::close(window);
            }
            WindowEvent::Focused(true) => notices::clear(),
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("failed to start Jian Desktop")
        .run(|app, event| match event {
            RunEvent::Exit => {
                // Gone at once, though the gateway takes a moment to end.
                if let Some(window) = app.get_webview_window(window::MAIN) {
                    let _ = window.hide();
                }
                if let Some(tray) = app.tray_by_id(tray::ID) {
                    let _ = tray.set_visible(false);
                }
                gateway::stop(app);
            }
            // The Dock's icon.
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => window::show(app),
            _ => {}
        });
}
