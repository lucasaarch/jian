//! The screen of this computer for the agents: the app as its own helper, and what the person allowed
//! it.

use serde::{Deserialize, Serialize};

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
    use jian_computer_use::person::{ask_to_act, ask_to_see, may_act, may_see, show_settings};

    use super::{Allowed, Permission};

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
}

#[cfg(not(target_os = "macos"))]
mod native {
    use super::{Allowed, Permission};

    pub fn allowed() -> Allowed {
        Allowed {
            screen: true,
            input: true,
        }
    }

    pub fn ask(_: Permission) {}
}
