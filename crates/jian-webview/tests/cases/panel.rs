//! A conversation's browser, as a person has it: the tabs its agent reads.

use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use dispatch2::DispatchQueue;
use jian_webview::panel::{self, Act, Clear, Cookie, Download, Fetched, State};
use objc2::{MainThreadMarker, MainThreadOnly, rc::Retained};
use objc2_app_kit::{NSBackingStoreType, NSView, NSWindow, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect, NSSize};

use crate::site::Site;

/// On the thread of the windows, where the panel is.
fn main<T: Send>(work: impl FnOnce() -> T + Send) -> T {
    let mut out = None;
    DispatchQueue::main().exec_sync(|| out = Some(work()));
    out.unwrap()
}

fn state(name: &str) -> State {
    main(|| panel::state(name))
}

/// The address of the tab in front.
fn at(state: &State) -> &str {
    let front = state.tabs.iter().find(|tab| Some(tab.id) == state.active);
    front.map_or("", |tab| &tab.url)
}

fn loading(state: &State) -> bool {
    state.tabs.iter().any(|tab| tab.loading)
}

async fn until(name: &str, what: &str, fine: impl Fn(&State) -> bool) {
    let start = Instant::now();
    loop {
        let now = state(name);
        if fine(&now) {
            return;
        }
        let tabs: Vec<_> = now.tabs.iter().map(|tab| (&tab.url, tab.loading)).collect();
        assert!(
            start.elapsed() < Duration::from_secs(20),
            "{what}: {tabs:?}, {:?} in front, {:?}",
            now.active,
            now.error
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn go(name: &str, url: &str) {
    assert!(main(|| panel::go(name, url)));
    until(name, url, |state| at(state) == url && !loading(state)).await;
}

/// Where this test keeps its tabs.
fn file() -> PathBuf {
    PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("tabs-{}.json", std::process::id()))
}

/// Where this test's downloads go.
fn folder() -> PathBuf {
    PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("downloads-{}", std::process::id()))
}

struct Window(usize);

impl Window {
    fn new() -> Self {
        Self(main(|| {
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
        }))
    }

    fn show(&self, name: &str) {
        self.put(name, false);
    }

    fn put(&self, name: &str, under: bool) {
        let window = self.0;
        main(|| {
            let window = window as *mut std::ffi::c_void;
            // SAFETY: the window is alive for the whole test.
            unsafe { panel::show(name, window, [300.0, 40.0, 300.0, 360.0], under) }
        });
    }

    /// Something of the window's own all over it, as the app's view is.
    fn cover(&self) {
        let window = self.0;
        main(|| {
            let mtm = MainThreadMarker::new().unwrap();
            // SAFETY: the window is alive for the whole test, and this is its thread.
            let content = unsafe { &*(window as *const NSWindow) }
                .contentView()
                .unwrap();
            content.addSubview(&NSView::initWithFrame(NSView::alloc(mtm), content.bounds()));
        });
    }

    /// Whether what a hand would press there is the page.
    fn pressed(&self) -> bool {
        let window = self.0;
        main(|| {
            // SAFETY: the window is alive for the whole test, and this is its thread.
            let window = unsafe { &*(window as *const NSWindow) };
            let hit = window
                .contentView()
                .unwrap()
                .hitTest(NSPoint::new(450.0, 100.0));
            hit.is_some_and(|hit| hit.class().name().to_string_lossy().contains("WKWebView"))
        })
    }
}

pub async fn shared() {
    const NAME: &str = "agent/thread";
    let site = Site::start().await;
    let browser = super::browser();
    let window = Window::new();
    assert!(state(NAME).tabs.is_empty());
    assert!(browser.front(NAME).await.unwrap().is_none());
    // Not sent where no browser goes.
    window.show(NAME);
    assert!(!main(|| panel::go(NAME, "file:///etc/hosts")));
    assert!(!main(|| panel::go(NAME, "not an address")));
    assert!(state(NAME).tabs.is_empty());

    // What the person has in front of them is read as they left it, and is not loaded again.
    go(NAME, &site.url("/set")).await;
    go(NAME, &site.url("/read")).await;

    // Under what else is in the window it is pressed no more, and is neither away nor resized: it
    // hears of nothing.
    window.cover();
    window.show(NAME);
    let front = browser.front(NAME).await.unwrap().unwrap();
    let heard = "(window.heard=[],['resize','visibilitychange','pagehide'].forEach(function(what){\
                 addEventListener(what,function(){heard.push(what)},true)}),true)";
    front.evaluates().evaluate(heard).await.unwrap();
    for under in [true, false, true, false] {
        window.put(NAME, under);
        assert_eq!(window.pressed(), !under);
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    let heard = front.evaluates().evaluate("window.heard").await.unwrap();
    assert_eq!(heard, serde_json::json!([]));
    front.close().await;
    let hits = site.hits().len();
    let mut front = browser.front(NAME).await.unwrap().unwrap();
    assert!(front.page().await.unwrap().url.ends_with("/read"));
    assert!(front.text().await.unwrap().contains("js=1"));
    front.close().await;
    main(panel::hide);
    window.show(NAME);
    let drawn = panel::picture(NAME.to_owned()).await.unwrap();
    assert!(drawn.starts_with(b"\x89PNG"));
    assert_eq!(site.hits().len(), hits, "it was loaded again");
    main(|| panel::act(NAME, Act::Back));
    until(NAME, "back", |now| at(now).ends_with("/set") && now.forward).await;

    // The agent works in a tab of its own, and what the person has stays in front of them.
    let mut agent = browser.open_named(NAME).await.unwrap();
    agent.navigate(&site.url("/read")).await.unwrap();
    assert!(agent.text().await.unwrap().contains("js=1"));
    until(NAME, "the agent's tab", |now| {
        now.tabs.len() == 2 && now.tabs[1].url.ends_with("/read") && at(now).ends_with("/set")
    })
    .await;
    // It goes on in that tab, whatever the person does with theirs.
    let own = state(NAME).tabs[1].id;
    main(|| panel::select(NAME, own));
    main(|| panel::new_tab(NAME));
    agent.navigate(&site.url("/")).await.unwrap();
    until(NAME, "its own tab", |now| {
        now.tabs.len() == 3 && now.tabs[1].url == site.url("/") && at(now).is_empty()
    })
    .await;
    // A new tab is at nothing, so there the agent's own page is what there is to read.
    assert!(browser.front(NAME).await.unwrap().is_none());
    // It leaves it, and the person still has the tab.
    agent.close().await;
    main(|| panel::select(NAME, own));
    until(NAME, "left", |now| at(now) == site.url("/")).await;

    // Closed by the person, the next one it opens is another.
    main(|| panel::close(NAME, own));
    let mut agent = browser.open_named(NAME).await.unwrap();
    agent.navigate(&site.url("/read")).await.unwrap();
    until(NAME, "another", |now| {
        now.tabs.iter().all(|tab| tab.id != own)
    })
    .await;
    agent.close().await;
}

pub async fn tabs() {
    const NAME: &str = "agent/tabs";
    let site = Site::start().await;
    main(|| panel::start(&file(), &folder()));
    let window = Window::new();
    window.show(NAME);
    go(NAME, &site.url("/")).await;
    main(|| panel::new_tab(NAME));
    // One that is at nothing is the new one.
    main(|| panel::new_tab(NAME));
    assert_eq!(state(NAME).tabs.len(), 2);
    go(NAME, &site.url("/set")).await;
    main(|| panel::new_tab(NAME));
    go(NAME, &site.url("/read")).await;
    let ids: Vec<u64> = state(NAME).tabs.iter().map(|tab| tab.id).collect();

    // The one after the one that is closed comes to the front, and the last when there is none.
    main(|| panel::select(NAME, ids[0]));
    main(|| panel::close(NAME, ids[0]));
    until(NAME, "the next", |now| at(now).ends_with("/set")).await;
    main(|| panel::select(NAME, ids[2]));
    main(|| panel::close(NAME, ids[2]));
    until(NAME, "the last", |now| at(now).ends_with("/set")).await;
    // What was closed is opened again, the last one first, and that of no address is not.
    main(|| panel::new_tab(NAME));
    let blank = state(NAME).active.unwrap();
    main(|| panel::close(NAME, blank));
    assert!(main(|| panel::reopen(NAME)));
    until(NAME, "opened again", |now| {
        at(now).ends_with("/read") && !loading(now)
    })
    .await;
    assert!(main(|| panel::reopen(NAME)));
    until(NAME, "the first", |now| {
        at(now) == site.url("/") && !loading(now)
    })
    .await;
    assert!(!main(|| panel::reopen(NAME)));
    assert_eq!(state(NAME).tabs.len(), 3);
    for _ in 0..2 {
        let last = state(NAME).active.unwrap();
        main(|| panel::close(NAME, last));
    }
    // Of a tab that is not there nothing is asked.
    main(|| panel::select(NAME, 9999));
    main(|| panel::close(NAME, 9999));
    assert_eq!(state(NAME).active, Some(ids[1]));
    main(|| panel::new_tab(NAME));
    go(NAME, &site.url("/")).await;
    main(|| panel::select(NAME, ids[1]));

    // The app ends and starts again: they are where they were, and no page is loaded until it is
    // in front.
    tokio::time::sleep(Duration::from_millis(700)).await;
    main(jian_webview::end);
    let hits = site.hits().len();
    main(|| panel::start(&file(), &folder()));
    let urls: Vec<String> = state(NAME).tabs.iter().map(|tab| tab.url.clone()).collect();
    assert_eq!(urls, [site.url("/set"), site.url("/")]);
    assert_eq!(state(NAME).tabs[1].title, "Home");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(site.hits().len(), hits);
    window.show(NAME);
    until(NAME, "made again", |now| {
        at(now).ends_with("/set") && !loading(now)
    })
    .await;
    assert_eq!(site.hits().len(), hits + 1);
    // Read from a tab that nobody has brought back yet, it is.
    main(panel::hide);
    main(|| panel::select(NAME, state_id(NAME, 1)));
    let mut front = super::browser().front(NAME).await.unwrap().unwrap();
    assert!(front.text().await.unwrap().contains("Hello readable world"));
    front.close().await;

    // Nobody but this person reads where they have been.
    let mode = std::fs::metadata(file()).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);
    std::fs::write(file(), "{ not a book").unwrap();
    main(|| panel::start(&file(), &folder()));
    assert!(state(NAME).tabs.is_empty());
}

fn state_id(name: &str, at: usize) -> u64 {
    panel::state(name).tabs[at].id
}

pub async fn beside() {
    const NAME: &str = "agent/beside";
    let site = Site::start().await;
    Window::new().show(NAME);
    // A page opens none by itself, however it asks.
    go(NAME, &site.url("/opens")).await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(state(NAME).tabs.len(), 1);
}

pub async fn places() {
    const NAME: &str = "agent/places";
    let site = Site::start().await;
    let window = Window::new();
    window.show(NAME);
    let offered = || main(|| panel::offered(NAME));
    let urls = || -> Vec<String> { offered().recents.into_iter().map(|p| p.url).collect() };
    go(NAME, &site.url("/")).await;
    go(NAME, &site.url("/set")).await;
    assert_eq!(urls(), [site.url("/set"), site.url("/")]);
    assert_eq!(offered().recents[1].title, "Home");
    // Of the agent's, in all its conversations, and of no other agent's.
    assert_eq!(main(|| panel::offered("agent/else")).recents.len(), 2);
    assert!(main(|| panel::offered("other/places")).recents.is_empty());

    // Where the agent goes is not where the person was.
    let browser = super::browser();
    let mut agent = browser.open_named(NAME).await.unwrap();
    agent.navigate(&site.url("/read")).await.unwrap();
    agent.close().await;
    assert_eq!(urls().len(), 2);

    let home = site.url("/");
    main(|| panel::set_favorite(NAME, &home, "Home", true));
    main(|| panel::set_favorite(NAME, "javascript:alert(1)", "Not a page", true));
    assert_eq!(offered().favorites.len(), 1);
    assert_eq!(urls(), [site.url("/set")]);
    let first = state(NAME).tabs[0].id;
    main(|| panel::select(NAME, first));
    main(|| panel::act(NAME, Act::Back));
    until(NAME, "back", |now| at(now) == home && now.favorite).await;
    main(|| panel::forget(NAME, &site.url("/set")));
    assert!(urls().is_empty());
    go(NAME, &site.url("/set")).await;
    panel::clear(NAME.to_owned(), Clear::History).await;
    assert!(urls().is_empty() && offered().favorites.len() == 1);
    main(|| panel::set_favorite(NAME, &home, "", false));
    assert!(offered().favorites.is_empty());
    // The one in front is one as it is now.
    main(|| panel::set_front_favorite(NAME, true));
    assert_eq!(offered().favorites[0].url, site.url("/set"));
    main(|| panel::set_front_favorite(NAME, false));
    assert!(offered().favorites.is_empty());
    main(|| panel::set_front_favorite("agent/nothing", true));
    assert!(offered().favorites.is_empty());
}

pub async fn logins() {
    let site = Site::start().await;
    let browser = super::browser();
    let read = async |name: &str| {
        let mut page = browser.open_named(name).await.unwrap();
        page.navigate(&site.url("/read")).await.unwrap();
        let text = page.text().await.unwrap();
        page.close().await;
        text
    };
    let mut page = browser.open_named("ada/one").await.unwrap();
    page.navigate(&site.url("/set")).await.unwrap();
    page.close().await;
    // Its other conversation is signed in as it is, and another agent is not.
    let text = read("ada/two").await;
    assert!(
        text.contains("js=1") && text.contains("storage=A"),
        "{text}"
    );
    let text = read("theo/one").await;
    assert!(
        !text.contains("js=1") && !text.contains("storage=A"),
        "{text}"
    );
    panel::clear("ada/one".to_owned(), Clear::Cache).await;
    assert!(read("ada/two").await.contains("js=1"));
    panel::clear("ada/one".to_owned(), Clear::Cookies).await;
    let text = read("ada/two").await;
    assert!(
        !text.contains("js=1") && !text.contains("storage=A"),
        "{text}"
    );
}

pub async fn brought() {
    let site = Site::start().await;
    let cookie = |host: &str, name: &str, over: bool| Cookie {
        host: host.to_owned(),
        name: name.to_owned(),
        value: "brought".to_owned(),
        path: "/".to_owned(),
        secure: false,
        http_only: false,
        expires: Some(if over { 1.0 } else { 4_000_000_000.0 }),
        same_site: Some("lax"),
    };
    let cookies = vec![
        cookie("127.0.0.1", "mine", false),
        cookie("other.test", "theirs", false),
        // Of no host, it is none.
        cookie("", "nowhere", false),
    ];
    let brought = panel::bring("mira/one".to_owned(), cookies).await;
    assert_eq!(brought, Ok((2, 1)));
    let mut page = super::browser().open_named("mira/two").await.unwrap();
    page.navigate(&site.url("/read")).await.unwrap();
    let text = page.text().await.unwrap();
    assert!(
        text.contains("mine=brought") && !text.contains("theirs"),
        "{text}"
    );
    page.close().await;
    assert_eq!(
        panel::bring("mira/one".to_owned(), Vec::new()).await,
        Ok((0, 0))
    );
}

/// An agent's pointer goes where it acts and no further than its page, and leaves with its run.
pub async fn points() {
    const NAME: &str = "agent/points";
    let site = Site::start().await;
    let window = Window::new();
    window.show(NAME);
    go(NAME, &site.url("/acts")).await;
    let sessions = jian_browser::Sessions::new(super::browser(), Duration::from_secs(60));
    let who = jian_browser::Who {
        name: "Mira".to_owned(),
        color: "#4fd6a6".to_owned(),
    };
    let at = || main(|| panel::pointer(NAME));
    assert!(at().is_none());
    let seen = sessions.look(NAME, NAME, "run", "Press me").await.unwrap();
    let list = seen.unwrap().list;
    let on = list[1..list.find(']').unwrap()].parse().unwrap();
    let press = jian_browser::act::Act::Click { on };
    let done = sessions.act(NAME, NAME, "run", &press, &who).await;
    assert!(done.unwrap().unwrap().list.contains("Pressed \"Press me\""));
    let mut front = super::browser().front(NAME).await.unwrap().unwrap();
    let middle = "(function(){var r=[].find.call(document.querySelectorAll('button'),function(b){\
                  return b.textContent=='Press me'}).getBoundingClientRect();\
                  return [r.left+r.width/2,r.top+r.height/2]})()";
    let middle = front.evaluates().evaluate(middle).await.unwrap();
    let (x, y) = at().unwrap();
    assert!(
        (x - middle[0].as_f64().unwrap()).abs() < 1.0,
        "{x} {middle}"
    );
    assert!(
        (y - middle[1].as_f64().unwrap()).abs() < 1.0,
        "{y} {middle}"
    );
    // It is only looked at: what is under it is pressed, and it is in no picture of the page.
    assert!(window.pressed());
    let scroll = jian_browser::act::Act::Scroll {
        on: None,
        screens: 1.0,
    };
    let done = sessions.act(NAME, NAME, "run", &scroll, &who).await;
    assert!(done.unwrap().is_some());
    assert_ne!(at().unwrap(), (x, y));
    // The run of another takes nothing away.
    sessions.leave(NAME, "another").await;
    assert!(at().is_some());
    sessions.leave(NAME, "run").await;
    assert!(at().is_none());
    assert_eq!(super::panel::at(&state(NAME)), site.url("/acts"));
    front.text().await.unwrap();
    front.close().await;
    sessions.close(NAME).await;
}

pub async fn fails() {
    const NAME: &str = "agent/fails";
    let site = Site::start().await;
    Window::new().show(NAME);
    go(NAME, &site.url("/")).await;
    assert!(main(|| panel::go(NAME, "http://nowhere.invalid/")));
    until(NAME, "fails", |now| now.error.is_some() && !loading(now)).await;
    assert_eq!(at(&state(NAME)), "http://nowhere.invalid/");
    // Tried again it fails again, and is not the page from before.
    main(|| panel::act(NAME, Act::Reload));
    until(NAME, "again", |now| now.error.is_some() && !loading(now)).await;
    assert_eq!(at(&state(NAME)), "http://nowhere.invalid/");
    // It is nowhere the person was, and from it they go on.
    let offered = main(|| panel::offered(NAME));
    assert!(
        offered
            .recents
            .iter()
            .all(|place| !place.url.contains("nowhere"))
    );
    go(NAME, &site.url("/set")).await;
    assert!(state(NAME).error.is_none());
    // With nowhere to put it, a file is not brought.
    assert!(main(|| panel::go(NAME, &site.url("/file"))));
    until(NAME, "a file", |now| now.error.is_some()).await;
}

/// How what the pages bring is doing, once that is so.
async fn fetched(name: &str, what: &str, fine: impl Fn(&[Download]) -> bool) -> Vec<Download> {
    let start = Instant::now();
    loop {
        let now = main(|| panel::fetched(name));
        if fine(&now) {
            return now;
        }
        let all: Vec<_> = now.iter().map(|one| (&one.name, &one.state)).collect();
        assert!(start.elapsed() < Duration::from_secs(20), "{what}: {all:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The name macOS keeps for a file that came from the web.
fn marked(path: &std::path::Path) -> bool {
    let told = std::process::Command::new("xattr")
        .args(["-p", "com.apple.quarantine"])
        .arg(path)
        .output()
        .unwrap();
    told.status.success()
}

pub async fn downloads() {
    const NAME: &str = "agent/downloads";
    let site = Site::start().await;
    let to = folder();
    drop(std::fs::remove_dir_all(&to));
    main(|| panel::start(&file(), &to));
    Window::new().show(NAME);
    go(NAME, &site.url("/files")).await;
    let done = |count: usize| {
        move |all: &[Download]| {
            all.len() == count && all.iter().all(|one| one.state == Fetched::Done)
        }
    };

    // What the site says to keep is kept, though it could be shown, and the page stays.
    assert!(main(|| panel::go(NAME, &site.url("/attached"))));
    let all = fetched(NAME, "attached", done(1)).await;
    assert_eq!(all[0].name, "report.html");
    let first = to.join("report.html");
    assert_eq!(std::fs::read_to_string(&first).unwrap(), "<p>a report</p>");
    assert!(marked(&first));
    until(NAME, "stays", |now| {
        at(now) == site.url("/files") && !loading(now)
    })
    .await;
    assert!(state(NAME).error.is_none());

    // It is never put over another, nor where a link leads.
    std::os::unix::fs::symlink(to.join("elsewhere"), to.join("report 2.html")).unwrap();
    assert!(main(|| panel::go(NAME, &site.url("/attached"))));
    let all = fetched(NAME, "again", done(2)).await;
    assert_eq!(all[0].name, "report 3.html");
    assert!(!to.join("elsewhere").exists());

    // What cannot be shown is brought, and a tab that was nowhere is as good as new.
    let files = state(NAME).active.unwrap();
    let tab = main(|| panel::new_tab(NAME));
    assert!(main(|| panel::go(NAME, &site.url("/file"))));
    fetched(NAME, "in a new tab", done(3)).await;
    until(NAME, "goes", |now| now.tabs.iter().all(|one| one.id != tab)).await;
    assert_eq!(state(NAME).active, Some(files));
    assert!(state(NAME).error.is_none());

    // One that goes on is ended, and nothing of it is left.
    assert!(main(|| panel::go(NAME, &site.url("/never"))));
    let all = fetched(NAME, "the long one", |all| all[0].received > 0).await;
    assert_eq!(
        (all[0].total, &all[0].state),
        (Some(5_000_000), &Fetched::Going)
    );
    main(|| panel::cancel_download(all[0].id));
    fetched(NAME, "ended", |all| all[0].state == Fetched::Cancelled).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!to.join(&all[0].name).exists(), "{}", all[0].name);

    // It is the agent's list, and not another's. What is in it goes, and the files stay.
    assert_eq!(main(|| panel::fetched("agent/other")).len(), 4);
    assert!(main(|| panel::fetched("another/downloads")).is_empty());
    main(|| panel::forget_downloads(NAME));
    assert!(main(|| panel::fetched(NAME)).is_empty());
    assert!(first.exists());
    assert!(!main(|| panel::open_download(all[0].id)));

    // Of what an agent only goes to, nothing is brought.
    let browser = super::browser();
    let mut page = browser.open_named(NAME).await.unwrap();
    assert!(page.navigate(&site.url("/attached")).await.is_err());
    page.close().await;
    assert!(main(|| panel::fetched(NAME)).is_empty());
    drop(std::fs::remove_dir_all(&to));
}
