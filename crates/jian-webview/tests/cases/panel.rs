//! The page a person has in front of them is the one the agent reads.

use std::time::{Duration, Instant};

use dispatch2::DispatchQueue;
use jian_webview::panel::{self, Act, State};
use objc2::{MainThreadMarker, MainThreadOnly, rc::Retained};
use objc2_app_kit::{NSBackingStoreType, NSWindow, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect, NSSize};

use crate::site::Site;

/// On the thread of the windows, where the panel is.
fn main<T: Send>(work: impl FnOnce() -> T + Send) -> T {
    let mut out = None;
    DispatchQueue::main().exec_sync(|| out = Some(work()));
    out.unwrap()
}

async fn until(name: &'static str, fine: impl Fn(&State) -> bool + Send + Sync + Copy) {
    let start = Instant::now();
    while !main(|| panel::state(name).is_some_and(|state| fine(&state))) {
        assert!(
            start.elapsed() < Duration::from_secs(20),
            "the page never got there"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn window() -> usize {
    main(|| {
        let mtm = MainThreadMarker::new().unwrap();
        let frame = NSRect::new(NSPoint::new(40.0, 40.0), NSSize::new(600.0, 400.0));
        // SAFETY: on the main thread, and it is never closed.
        let window = unsafe {
            let window = NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                frame,
                NSWindowStyleMask::Titled,
                NSBackingStoreType::Buffered,
                false,
            );
            window.setReleasedWhenClosed(false);
            window
        };
        window.orderFrontRegardless();
        Retained::into_raw(window) as usize
    })
}

pub async fn shared() {
    const NAME: &str = "agent/thread";
    let site = Site::start().await;
    let browser = super::browser();
    assert!(!browser.has(NAME) && main(|| panel::state(NAME).is_none()));
    // Not shown before there is one, and not sent where no browser goes.
    let shown = window();
    let show = move || {
        main(move || {
            let window = shown as *mut std::ffi::c_void;
            // SAFETY: the window is alive for the whole test.
            unsafe { panel::show(NAME, window, [300.0, 40.0, 300.0, 360.0]) }
        })
    };
    assert!(!show());
    assert!(!main(|| panel::go(NAME, "file:///etc/hosts")));
    assert!(!main(|| panel::go(NAME, "not an address")));

    // The person opens it, and the agent reads it as they left it.
    let url = site.url("/set");
    assert!(main(|| panel::go(NAME, &url)));
    until(NAME, |state| state.url.ends_with("/set") && !state.loading).await;
    assert!(show() && browser.has(NAME));
    let mut agent = browser.open_named(NAME).await.unwrap();
    assert!(agent.page().await.unwrap().url.ends_with("/set"));

    // The agent moves it, and it is the same one, with what the person had in it.
    agent.navigate(&site.url("/read")).await.unwrap();
    assert!(agent.text().await.unwrap().contains("js=1"));
    until(NAME, |state| {
        state.url.ends_with("/read") && state.back && !state.forward
    })
    .await;
    let hits = site.hits().len();
    main(panel::hide);
    assert!(show());
    let drawn = panel::picture(NAME.to_owned()).await.unwrap();
    assert!(drawn.starts_with(b"\x89PNG"));
    assert!(agent.text().await.unwrap().contains("js=1"));
    assert_eq!(site.hits().len(), hits, "it was loaded again");
    main(|| panel::act(NAME, Act::Back));
    until(NAME, |state| state.url.ends_with("/set") && state.forward).await;

    // The agent leaves it, and the person still has it.
    agent.close().await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(browser.has(NAME));
    let mut again = browser.open_named(NAME).await.unwrap();
    assert!(again.page().await.unwrap().url.ends_with("/set"));
    again.close().await;

    // Another conversation's is another, and one nobody holds is gone.
    let mut other = browser.open_named("agent/other").await.unwrap();
    other.navigate(&site.url("/read")).await.unwrap();
    assert!(!other.text().await.unwrap().contains("js=1"));
    other.close().await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!browser.has("agent/other"));
}
