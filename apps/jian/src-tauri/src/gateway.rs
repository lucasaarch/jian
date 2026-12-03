//! The local gateway, which lives as long as the app and not as its window.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use jian_server_bin::desktop::{Computer, Working};
use tauri::{AppHandle, Manager};
use tokio_util::sync::CancellationToken;

/// The gateway's thread, and what ends it.
pub struct Gateway {
    shutdown: CancellationToken,
    task: Mutex<Option<JoinHandle<()>>>,
}

impl Gateway {
    /// On the thread of the windows. `folder` is where the system's web view may keep the pages of
    /// the agents.
    pub fn start(
        working: Working,
        folder: &Path,
        computer: Arc<Computer>,
    ) -> std::io::Result<Self> {
        let shutdown = CancellationToken::new();
        let task_shutdown = shutdown.clone();
        // Its pages live on this thread, which waits for the gateway once it is told to end.
        let browser = jian_webview::browser(shutdown.clone(), folder);
        let task = std::thread::Builder::new()
            .name("jian-local-gateway".into())
            .spawn(move || {
                let runtime = match tokio::runtime::Builder::new_multi_thread()
                    .enable_all()
                    .max_blocking_threads(jian_server_bin::desktop::MAX_BLOCKING_THREADS)
                    .build()
                {
                    Ok(runtime) => runtime,
                    Err(error) => {
                        tracing::error!(%error, "cannot start the local gateway runtime");
                        return;
                    }
                };
                let result = runtime.block_on(jian_server_bin::desktop::run_desktop_gateway(
                    task_shutdown,
                    working,
                    browser,
                    computer,
                ));
                if let Err(error) = result {
                    tracing::error!(%error, "the local Jian gateway stopped");
                }
            })?;
        Ok(Self {
            shutdown,
            task: Mutex::new(Some(task)),
        })
    }
}

/// Ends the gateway and waits for it. For the app's `Exit`, which every way of quitting comes
/// through, the system's own included, and where the app is still the only instance: one opened
/// meanwhile would stop the database this one is closing.
pub fn stop(app: &AppHandle) {
    let Some(gateway) = app.try_state::<Gateway>() else {
        return;
    };
    gateway.shutdown.cancel();
    jian_webview::end();
    let task = gateway.task.lock().ok().and_then(|mut task| task.take());
    if let Some(task) = task {
        let _ = task.join();
    }
}
