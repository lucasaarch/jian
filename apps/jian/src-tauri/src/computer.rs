//! The screen of this computer for the agents: the app as its own helper, what the person allowed it,
//! and how they take their computer back.

use std::sync::Arc;

use jian_server_bin::desktop::{Computer, HelperCommand};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

/// What the app is started with to be the helper, and then to say what it is allowed.
const HELPER: &str = "computer-helper";
const ALLOWED: &str = "--allowed";

/// Does what the app was started as, if that was the helper: it is a process of its own, so one that
/// is stuck can be ended, and so macOS is asked anew what it allows.
pub fn helps() -> bool {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some(HELPER) {
        return false;
    }
    let args: Vec<String> = args.collect();
    if args.iter().any(|arg| arg == ALLOWED) {
        let allowed = native::allowed();
        println!("{}{}", u8::from(allowed.screen), u8::from(allowed.input));
    } else {
        jian_computer_use::helper_main(args);
    }
    true
}

/// The screen, whose helper is this app.
pub fn make() -> std::io::Result<Arc<Computer>> {
    Ok(Computer::new(HelperCommand {
        program: std::env::current_exe()?,
        args: vec![HELPER.to_owned()],
        app: "Jian",
    }))
}

/// While an agent uses the screen, Escape anywhere ends it.
pub fn start(app: &AppHandle, computer: &Arc<Computer>) {
    let mut uses = computer.uses();
    let (app, computer) = (app.clone(), Arc::clone(computer));
    tauri::async_runtime::spawn(async move {
        while let Some(in_use) = uses.next().await {
            let computer = Arc::clone(&computer);
            let _ = app.run_on_main_thread(move || native::watch(in_use, computer));
        }
    });
}

/// What macOS allows the app. Elsewhere nothing has to be allowed.
#[derive(Clone, Copy, Serialize)]
pub struct Allowed {
    /// To read the screen.
    screen: bool,
    /// To move the pointer and to type.
    input: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    Screen,
    Input,
}

#[tauri::command]
pub async fn computer_allowed() -> Allowed {
    tauri::async_runtime::spawn_blocking(|| {
        let app = std::env::current_exe().ok()?;
        let said = std::process::Command::new(app)
            .args([HELPER, ALLOWED])
            .output();
        let said = said.ok()?.stdout;
        Some(Allowed {
            screen: said.first() == Some(&b'1'),
            input: said.get(1) == Some(&b'1'),
        })
    })
    .await
    .ok()
    .flatten()
    .unwrap_or(Allowed {
        screen: false,
        input: false,
    })
}

/// Has the system ask the person, and shows them where it is allowed.
#[tauri::command]
pub fn computer_ask(permission: Permission) {
    native::ask(permission);
}

#[cfg(target_os = "macos")]
mod native {
    use std::cell::RefCell;
    use std::sync::Arc;

    use jian_computer_use::person::{
        EscapeWatch, ask_to_act, ask_to_see, may_act, may_see, show_settings,
    };
    use jian_server_bin::desktop::Computer;

    use super::{Allowed, Permission};

    thread_local! {
        static WATCH: RefCell<Option<EscapeWatch>> = const { RefCell::new(None) };
    }

    pub fn allowed() -> Allowed {
        Allowed {
            screen: may_see(),
            input: may_act(),
        }
    }

    pub fn ask(permission: Permission) {
        match permission {
            Permission::Screen => ask_to_see(),
            Permission::Input => ask_to_act(),
        }
        show_settings(match permission {
            Permission::Screen => "Privacy_ScreenCapture",
            Permission::Input => "Privacy_Accessibility",
        });
    }

    /// On the thread of the windows.
    pub fn watch(in_use: bool, computer: Arc<Computer>) {
        let Some(mtm) = objc2::MainThreadMarker::new() else {
            return;
        };
        WATCH.with_borrow_mut(|watch| {
            *watch = in_use.then(|| EscapeWatch::new(mtm, move || computer.interrupt()));
        });
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use std::sync::Arc;

    use jian_server_bin::desktop::Computer;

    use super::{Allowed, Permission};

    pub fn allowed() -> Allowed {
        Allowed {
            screen: true,
            input: true,
        }
    }

    pub fn ask(_: Permission) {}

    pub fn watch(_: bool, _: Arc<Computer>) {}
}
