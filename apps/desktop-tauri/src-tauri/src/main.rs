#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{Manager, WindowEvent};
use tokio_util::sync::CancellationToken;

struct GatewayLifecycle {
    shutdown: CancellationToken,
    task: Mutex<Option<std::thread::JoinHandle<()>>>,
    closing: AtomicBool,
}

fn main() {
    jian::desktop::init_observability();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            jian_desktop_tauri::commands::get_platform,
            jian_desktop_tauri::commands::save_download
        ])
        .setup(|app| {
            #[cfg(not(target_os = "macos"))]
            if let Some(window) = app.get_webview_window("main") {
                window.set_decorations(false)?;
            }

            let shutdown = CancellationToken::new();
            let task_shutdown = shutdown.clone();
            let task = std::thread::Builder::new()
                .name("jian-local-gateway".into())
                .spawn(move || {
                    let runtime = match tokio::runtime::Builder::new_multi_thread()
                        .enable_all()
                        .max_blocking_threads(jian::desktop::MAX_BLOCKING_THREADS)
                        .build()
                    {
                        Ok(runtime) => runtime,
                        Err(error) => {
                            tracing::error!(%error, "cannot start the local gateway runtime");
                            return;
                        }
                    };
                    let result =
                        runtime.block_on(jian::desktop::run_desktop_gateway(task_shutdown));
                    if let Err(error) = result {
                        tracing::error!(%error, "the local Jian gateway stopped");
                    }
                })?;
            app.manage(GatewayLifecycle {
                shutdown,
                task: Mutex::new(Some(task)),
                closing: AtomicBool::new(false),
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let Some(state) = window.app_handle().try_state::<GatewayLifecycle>() else {
                    return;
                };
                if state.closing.swap(true, Ordering::SeqCst) {
                    return;
                }
                state.shutdown.cancel();
                let task = state.task.lock().ok().and_then(|mut task| task.take());
                let app = window.app_handle().clone();
                std::thread::spawn(move || {
                    if let Some(task) = task {
                        let _ = task.join();
                    }
                    app.exit(0);
                });
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to run Jian Desktop");
}
