#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser;
mod computer;
mod login;
mod machine;
mod machine_commands;
mod notices;
#[cfg(unix)]
mod path;
mod runs;
#[cfg(target_os = "macos")]
mod scroll_gesture;
mod session;
mod session_commands;
mod tray;
mod updates;
mod window;

use tauri::{Manager, RunEvent, WindowEvent};
use tokio_util::sync::CancellationToken;

/// Ends what waits on the thread of the windows for the integrated browser's pages, as the app ends.
struct PagesStop(CancellationToken);

fn main() {
    if computer::helps() {
        return;
    }
    let context = tauri::generate_context!();
    #[cfg(unix)]
    path::take(&context.config().identifier);
    observe();
    tauri::Builder::default()
        // Before everything: a second instance ends here, and the one that is there is shown.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|arg| arg == window::HIDDEN) {
                window::show(app);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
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
            updates::desktop_preview_update,
            notices::notifies,
            notices::run_ended,
            notices::set_notifies,
            tray::runs_working,
            session_commands::session_current,
            session_commands::session_refresh_gateway,
            session_commands::session_set_own,
            session_commands::session_sign_in,
            session_commands::session_sign_out,
            session_commands::session_cancel_sign_in,
            session_commands::session_clear,
            machine_commands::machine_start,
            machine_commands::machine_set,
            machine_commands::machine_sign_out,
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
            #[cfg(target_os = "macos")]
            scroll_gesture::start(app.handle().clone());

            #[cfg(not(target_os = "macos"))]
            if let Some(window) = app.get_webview_window(window::MAIN) {
                window.set_decorations(false)?;
            }

            app.manage(tray::start(app.handle())?);
            app.manage(std::sync::Mutex::new(runs::Told::default()));
            browser::start(app.handle())?;
            // Its pages live on this thread, the one of the windows. The machine link drives it
            // for a remote agent, so an agent's page is the one the panel shows.
            let stop = CancellationToken::new();
            let pages = app.path().app_cache_dir()?.join("pages");
            let pages = jian_webview::browser(stop.clone(), &pages);
            app.manage(PagesStop(stop));
            app.manage(machine_commands::machine(app.handle(), pages)?);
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
        .build(context)
        .expect("failed to start Jian Desktop")
        .run(|app, event| match event {
            // Every way of quitting comes through here, the system's own included.
            RunEvent::Exit => {
                if let Some(stop) = app.try_state::<PagesStop>() {
                    stop.0.cancel();
                }
                jian_webview::end();
                // The machine stays the home's, its token kept: only its commands end with the app.
                if let Some(machine) = app.try_state::<machine::Machine>() {
                    machine.stop();
                }
                jian_remote::process::reap_all();
            }
            // The Dock's icon.
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => window::show(app),
            _ => {}
        });
}

/// The log, filtered by `RUST_LOG`, `info` when it is not set.
fn observe() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    tracing_subscriber::fmt().with_env_filter(filter).init();
}
