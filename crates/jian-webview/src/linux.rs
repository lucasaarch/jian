//! The pages on Linux: a `WebKitGTK` view each, in a window that is drawn in memory and on no screen.
//!
//! The window is shown while the page is read, as a page that is not has its timers slowed and draws
//! nothing. Each page has a context of its own that is kept nowhere, which is what isolates it.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::Path;
use std::rc::Rc;

use gtk::gio;
use gtk::glib::object::ObjectType;
use gtk::glib::{self, ControlFlow, Priority};
use gtk::prelude::*;
use jian_browser::act::Input;
use jian_browser::{BrowserError, VIEWPORT};
use webkit2gtk::{
    LoadEvent, NavigationPolicyDecision, NavigationPolicyDecisionExt, NetworkError,
    PermissionRequestExt, PolicyDecisionExt, PolicyDecisionType, PrintOperation, PrintOperationExt,
    ResponsePolicyDecision, ResponsePolicyDecisionExt, SnapshotOptions, SnapshotRegion,
    URIRequestExt, UserContentInjectedFrames, UserContentManagerExt, UserScript,
    UserScriptInjectionTime, WebContext, WebView, WebViewExt,
};

use crate::session::{A_FILE, ONLY_WEB, Reply, may_open};

/// The world the scripts that read a page run in.
const WORLD: &str = "jian";
const WIDE: i32 = VIEWPORT.0 as i32;
const TALL: i32 = VIEWPORT.1 as i32;

thread_local! {
    /// Only the main thread's has anything in it.
    static PAGES: RefCell<HashMap<u64, Rc<Page>>> = RefCell::default();
}

struct Page {
    view: WebView,
    window: gtk::OffscreenWindow,
    waiting: Rc<Waiting>,
    /// How many are reading it.
    awake: Cell<u32>,
    printing: RefCell<Option<PrintOperation>>,
}

impl Drop for Page {
    fn drop(&mut self) {
        // One whose script never ends would not end by itself.
        self.view.terminate_web_process();
        // SAFETY: nothing else holds the window, and this is the thread it was made on.
        unsafe { self.window.destroy() };
    }
}

/// What a page is waited for, and by whom.
#[derive(Default)]
struct Waiting {
    load: Cell<Option<Reply<()>>>,
    /// Why the load was refused here, which `WebKit` reports as one that was interrupted.
    refused: Cell<Option<&'static str>>,
    /// The load ended because the page moved on, and what it moved to follows: its end, which
    /// `WebKit` tells of like any other, is not waited for.
    moved: Cell<bool>,
}

impl Waiting {
    fn loaded(&self, result: Result<(), BrowserError>) {
        if let Some(reply) = self.load.take() {
            let _ = reply.send(result);
        }
    }

    fn failed(&self, error: &glib::Error) {
        if let Some(why) = self.refused.take() {
            self.loaded(Err(BrowserError::Blocked(why.to_owned())));
        } else if error.matches(NetworkError::Cancelled) {
            self.moved.set(true);
        } else {
            self.loaded(Err(BrowserError::Network(error.message().to_owned())));
        }
    }
}

fn unsupported(why: &str) -> BrowserError {
    BrowserError::Unsupported(why.to_owned())
}

pub fn on_main(work: impl FnOnce() + Send + 'static) {
    // Not `MainContext::invoke`: with the loop not yet running it would run `work` right here.
    let mut work = Some(work);
    glib::idle_add_full(Priority::DEFAULT, move || {
        if let Some(work) = work.take() {
            work();
        }
        ControlFlow::Break
    });
}

fn find(id: u64) -> Option<Rc<Page>> {
    PAGES.with_borrow(|pages| pages.get(&id).cloned())
}

pub fn open(id: u64, _name: Option<String>, reply: Reply<()>) {
    let page = Rc::new(make());
    PAGES.with_borrow_mut(|pages| pages.insert(id, page));
    let _ = reply.send(Ok(()));
}

fn make() -> Page {
    let view = WebView::builder()
        .web_context(&WebContext::new_ephemeral())
        .build();
    // Without something that is of it, WebKit lets go of the world after each script, and of what
    // the one before kept there for the next: which of the page's elements has which number.
    if let Some(manager) = view.user_content_manager() {
        manager.add_script(&UserScript::for_world(
            ";",
            UserContentInjectedFrames::TopFrame,
            UserScriptInjectionTime::Start,
            WORLD,
            &[],
            &[],
        ));
    }
    view.set_is_muted(true);
    view.set_size_request(WIDE, TALL);
    let waiting = Rc::new(Waiting::default());

    view.connect_load_changed({
        let waiting = Rc::clone(&waiting);
        move |_, event| match event {
            LoadEvent::Started => waiting.moved.set(false),
            LoadEvent::Finished if !waiting.moved.take() => waiting.loaded(Ok(())),
            _ => {}
        }
    });
    view.connect_load_failed({
        let waiting = Rc::clone(&waiting);
        move |_, _, _, error| {
            waiting.failed(error);
            true
        }
    });
    view.connect_web_process_terminated({
        let waiting = Rc::clone(&waiting);
        move |_, _| waiting.loaded(Err(BrowserError::Closed))
    });
    view.connect_decide_policy({
        let waiting = Rc::clone(&waiting);
        move |_, decision, kind| decide(&waiting, decision, kind)
    });
    // Nobody is there to be asked, and what WebKit would do by itself is ask.
    view.connect_permission_request(|_, request| {
        request.deny();
        true
    });
    view.connect_script_dialog(|_, _| true);
    // With no password, the site's page for who has none is what is loaded.
    view.connect_authenticate(|_, request| {
        // SAFETY: the request is alive for this call, and no password is what null says. The safe
        // bindings do not have it.
        unsafe {
            webkit2gtk::ffi::webkit_authentication_request_authenticate(
                request.as_ptr(),
                std::ptr::null_mut(),
            );
        }
        true
    });
    view.connect_create(|_, _| None);

    let window = gtk::OffscreenWindow::new();
    window.set_default_size(WIDE, TALL);
    window.add(&view);
    Page {
        view,
        window,
        waiting,
        awake: Cell::new(0),
        printing: RefCell::default(),
    }
}

fn decide(
    waiting: &Waiting,
    decision: &webkit2gtk::PolicyDecision,
    kind: PolicyDecisionType,
) -> bool {
    let refused = match kind {
        PolicyDecisionType::NavigationAction => decision
            .downcast_ref::<NavigationPolicyDecision>()
            .and_then(NavigationPolicyDecisionExt::navigation_action)
            .and_then(|action| action.request())
            .and_then(|request| request.uri())
            .is_none_or(|url| !may_open(&url))
            .then_some((ONLY_WEB, true)),
        PolicyDecisionType::Response => decision
            .downcast_ref::<ResponsePolicyDecision>()
            .filter(|response| !response.is_mime_type_supported())
            .map(|response| (A_FILE, response.is_main_frame_main_resource())),
        _ => Some((ONLY_WEB, false)),
    };
    match refused {
        Some((why, page)) => {
            if page {
                waiting.refused.set(Some(why));
            }
            decision.ignore();
        }
        None => decision.use_(),
    }
    true
}

pub fn awake(id: u64, one_more: bool) {
    let Some(page) = find(id) else { return };
    let before = page.awake.get();
    let now = if one_more {
        before + 1
    } else {
        before.saturating_sub(1)
    };
    page.awake.set(now);
    if before == 0 && now > 0 {
        page.window.show_all();
    } else if before > 0 && now == 0 {
        page.window.hide();
    }
}

pub fn load(id: u64, url: &str, reply: Reply<()>) {
    let Some(page) = find(id) else { return };
    page.waiting.refused.set(None);
    page.waiting.moved.set(false);
    page.waiting.load.set(Some(reply));
    page.view.load_uri(url);
}

pub fn stop_loading(id: u64) {
    if let Some(page) = find(id) {
        page.waiting.load.set(None);
        page.view.stop_loading();
    }
}

/// In a world of its own: the page can neither see the script nor change what it calls.
pub fn evaluate(id: u64, script: &str, reply: Reply<String>) {
    let Some(page) = find(id) else { return };
    page.view.evaluate_javascript(
        script,
        Some(WORLD),
        None,
        gio::Cancellable::NONE,
        move |said| {
            let _ = reply.send(match said {
                Ok(value) => Ok(javascriptcore::ValueExt::to_str(&value).to_string()),
                Err(error) => Err(unsupported(&format!(
                    "the page's script failed: {}",
                    error.message()
                ))),
            });
        },
    );
}

/// The page's own script makes them: nothing here makes what a page takes for a hand's.
pub fn input(id: u64, _: Input, reply: Reply<bool>) {
    if find(id).is_some() {
        let _ = reply.send(Ok(false));
    }
}

/// A page opens no other here.
pub fn follow(_: u64, reply: Reply<()>) {
    let _ = reply.send(Ok(()));
}

/// Nobody sees the page, so nobody sees who acts in it.
pub fn dress(_: u64, _: &jian_browser::Who) {}

/// As `dress`.
pub fn leave(_: u64) {}

/// What a page asks is answered by nobody here, and is not kept.
pub fn rest(_: u64, reply: Reply<Option<String>>) {
    let _ = reply.send(Ok(None));
}

pub fn screenshot(id: u64, reply: Reply<Vec<u8>>) {
    let Some(page) = find(id) else { return };
    page.view.snapshot(
        SnapshotRegion::Visible,
        SnapshotOptions::NONE,
        gio::Cancellable::NONE,
        move |drawn| {
            let drawn = drawn.ok().and_then(|surface| png(&surface).ok());
            let _ = reply.send(drawn.ok_or_else(|| unsupported("the page could not be drawn")));
        },
    );
}

/// One pixel per point, whatever the screen has.
fn png(drawn: &cairo::Surface) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let picture = cairo::ImageSurface::create(cairo::Format::ARgb32, WIDE, TALL)?;
    let pen = cairo::Context::new(&picture)?;
    pen.set_source_surface(drawn, 0.0, 0.0)?;
    pen.paint()?;
    let mut png = Vec::new();
    picture.write_to_png(&mut png)?;
    Ok(png)
}

pub fn print(id: u64, to: &Path, reply: Reply<()>) {
    let Some(page) = find(id) else { return };
    if page.printing.borrow().is_some() {
        let _ = reply.send(Err(unsupported("the page is already being printed")));
        return;
    }
    let Ok(uri) = glib::filename_to_uri(to, None) else {
        let _ = reply.send(Err(unsupported("there is no file to print to")));
        return;
    };
    let settings = gtk::PrintSettings::new();
    // Its name in the person's language, which is what GTK looks it up by.
    settings.set_printer(&glib::dgettext(Some("gtk30"), "Print to File"));
    settings.set("output-file-format", Some("pdf"));
    settings.set("output-uri", Some(&uri));
    let setup = gtk::PageSetup::new();
    for set in [
        gtk::PageSetup::set_top_margin,
        gtk::PageSetup::set_bottom_margin,
        gtk::PageSetup::set_left_margin,
        gtk::PageSetup::set_right_margin,
    ] {
        set(&setup, 0.0, gtk::Unit::Points);
    }
    let operation = PrintOperation::builder()
        .web_view(&page.view)
        .print_settings(&settings)
        .page_setup(&setup)
        .build();
    let reply = Rc::new(Cell::new(Some(reply)));
    operation.connect_failed({
        let reply = Rc::clone(&reply);
        move |_, error| {
            if let Some(reply) = reply.take() {
                let _ = reply.send(Err(unsupported(error.message())));
            }
        }
    });
    let done = Rc::downgrade(&page);
    operation.connect_finished(move |_| {
        if let Some(reply) = reply.take() {
            let _ = reply.send(Ok(()));
        }
        if let Some(page) = done.upgrade() {
            page.printing.take();
        }
    });
    page.printing.replace(Some(operation.clone()));
    operation.print();
}

pub fn close(id: u64) {
    let page = PAGES.with_borrow_mut(|pages| pages.remove(&id));
    if let Some(page) = page {
        page.waiting.loaded(Err(BrowserError::Closed));
    }
}

/// Every page is closed, on the thread they live on.
pub fn end() {
    for page in PAGES.take().into_values() {
        page.waiting.loaded(Err(BrowserError::Closed));
    }
}
