//! The web view, run for real against a server on loopback. It needs the thread of the windows, so
//! this is a main and not a set of `#[test]`s: it runs their loop, and the tests beside it. What it
//! takes of a test's arguments is what cargo and nextest give: `--list`, and names.

#![allow(clippy::unwrap_used, clippy::panic, clippy::print_stdout)]
#![cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(unused))]

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod cases;
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "../../jian-browser/tests/engines/site.rs"]
mod site;

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn main() {}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let listing = args.iter().any(|arg| arg == "--list");
    if listing {
        // None of them is `#[ignore]`, which nextest asks for apart.
        if !args.iter().any(|arg| arg == "--ignored") {
            for (name, _) in cases::ALL {
                println!("{name}: test");
            }
        }
        return;
    }
    let names: Vec<&String> = args.iter().filter(|arg| !arg.starts_with('-')).collect();
    let chosen = cases::ALL
        .iter()
        .filter(|(name, _)| names.is_empty() || names.iter().any(|n| name.contains(n.as_str())));
    let chosen: Vec<_> = chosen.collect();
    windows::run(move || {
        for (name, case) in chosen {
            println!("test {name} ...");
            let runtime = tokio::runtime::Runtime::new().unwrap();
            runtime.block_on(async {
                tokio::time::timeout(std::time::Duration::from_secs(120), case())
                    .await
                    .unwrap_or_else(|_| panic!("{name} did not end"));
            });
            println!("test {name} ... ok");
        }
    });
}

/// The loop, with `tests` on another thread. The process ends with them.
#[cfg(target_os = "macos")]
mod windows {
    use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};

    pub fn run(tests: impl FnOnce() + Send + 'static) {
        let mtm = objc2::MainThreadMarker::new().unwrap();
        let app = NSApplication::sharedApplication(mtm);
        app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
        std::thread::spawn(move || {
            let passed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(tests)).is_ok();
            std::process::exit(i32::from(!passed));
        });
        app.run();
    }
}

#[cfg(target_os = "linux")]
mod windows {
    pub fn run(tests: impl FnOnce() + Send + 'static) {
        if gtk::init().is_err() {
            println!("SKIPPED: there is no display");
            return;
        }
        std::thread::spawn(move || {
            let passed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(tests)).is_ok();
            std::process::exit(i32::from(!passed));
        });
        gtk::main();
    }
}
