//! The pages on macOS: a `WKWebView` each, in a window of one pixel nobody sees.
//!
//! A page in no window, or in one that others cover, has its timers slowed and draws nothing, and
//! what waits to be drawn is never written. So its window is above the others while the page is
//! read, and stays when the app is hidden; it has no color, lets every click through and is left
//! out of screenshots. With the screen locked the page is slowed all the same, and still read.
//!
//! Each page has a data store of its own that is kept nowhere, which is what isolates it. The page
//! knows nothing of the app: it is not one of Tauri's windows, and has none of its commands.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeSet, HashMap};
use std::ffi::c_void;
use std::fmt::Write as _;
use std::path::Path;
use std::rc::{Rc, Weak};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchTime};
use jian_browser::{BrowserError, VIEWPORT};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use objc2_app_kit::{
    NSBackingStoreType, NSBitmapImageFileType, NSBitmapImageRep, NSColor, NSFloatingWindowLevel,
    NSImage, NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob,
    NSPrintingPaginationMode, NSWindow, NSWindowCollectionBehavior, NSWindowOcclusionState,
    NSWindowSharingType, NSWindowStyleMask,
};
use objc2_foundation::{
    NSDictionary, NSError, NSMutableDictionary, NSNumber, NSPoint, NSRect, NSSize, NSString, NSURL,
    NSURLRequest,
};
use objc2_web_kit::{
    WKAudiovisualMediaTypes, WKContentWorld, WKFrameInfo, WKInactiveSchedulingPolicy,
    WKMediaCaptureType, WKNavigation, WKNavigationAction, WKNavigationActionPolicy,
    WKNavigationDelegate, WKNavigationResponse, WKNavigationResponsePolicy, WKNavigationType,
    WKPermissionDecision, WKSecurityOrigin, WKSnapshotConfiguration, WKUIDelegate, WKWebView,
    WKWebViewConfiguration, WKWebsiteDataStore, WKWindowFeatures,
};

use crate::panel::{Act, State};
use crate::session::{A_FILE, ONLY_WEB, Reply, may_open};

/// What Safari adds to the name every web view says it has. Sites refuse one that says less.
const SAFARI: &str = "Version/18.5 Safari/605.1.15";
/// `NSURLErrorCancelled`: the page moved on before it had loaded, and what it moved to follows.
const CANCELLED: isize = -999;
/// `WKErrorWebContentProcessTerminated` and `WKErrorWebViewInvalidated`.
const GONE: [isize; 2] = [2, 3];
/// The pixels are one per point in a picture, whatever the screen has.
const SIZE: NSSize = NSSize {
    width: VIEWPORT.0 as f64,
    height: VIEWPORT.1 as f64,
};

/// How long a page the person put away is kept, should they or the agent come back to it.
const KEPT: Duration = Duration::from_mins(10);

/// The names of the pages there are, for who is not on the main thread.
static NAMES: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

thread_local! {
    /// Only the main thread's has anything in these. The agents'.
    static PAGES: RefCell<HashMap<u64, Rc<Page>>> = RefCell::default();
    /// Every page with a name, whoever holds it: the agent, the person or both.
    static NAMED: RefCell<HashMap<String, Weak<Page>>> = RefCell::default();
    /// The person's, with how often each was put away or shown.
    static HELD: RefCell<HashMap<String, (Rc<Page>, u64)>> = RefCell::default();
    static PRINTING: RefCell<HashMap<u64, Printing>> = RefCell::default();
}

/// A page while it is printed, with what must be there until it is: the operation keeps neither its
/// window nor the one it tells.
struct Printing {
    reply: Reply<()>,
    _page: Rc<Page>,
    _tells: Retained<Printed>,
}

struct Page {
    view: Retained<WKWebView>,
    window: Retained<NSWindow>,
    delegate: Retained<Delegate>,
    /// How many are reading it.
    awake: Cell<u32>,
    name: Option<String>,
    /// Where the person has it in front of them: a window of the app's, and where in it.
    shown: RefCell<Option<(Retained<NSWindow>, NSRect)>>,
}

impl Page {
    /// Puts the view where it belongs now. Before the person, unless it is being read and they do
    /// not have it in sight, where it would be slowed as one nobody sees.
    fn settle(&self) {
        let shown = self.shown.borrow();
        let awake = self.awake.get() > 0;
        let seen = |window: &NSWindow| {
            window
                .occlusionState()
                .contains(NSWindowOcclusionState::Visible)
        };
        let (window, frame) = match &*shown {
            Some((window, frame)) if !awake || seen(window) => (window, *frame),
            _ => (&self.window, NSRect::new(NSPoint::ZERO, SIZE)),
        };
        let Some(content) = window.contentView() else {
            return;
        };
        // SAFETY: on the main thread, where the views are.
        let there = unsafe { self.view.superview() };
        if there.is_none_or(|there| !std::ptr::eq(&raw const *there, &raw const *content)) {
            content.addSubview(&self.view);
        }
        self.view.setFrame(frame);
        if awake && std::ptr::eq(&raw const **window, &raw const *self.window) {
            // Without the app coming to the front, which is the person's.
            self.window.orderFrontRegardless();
        } else {
            self.window.orderOut(None);
        }
    }
}

impl Drop for Page {
    fn drop(&mut self) {
        if let Some(name) = &self.name {
            names().remove(name);
        }
        self.window.orderOut(None);
        // SAFETY: the view and the window live on the main thread, where every page is dropped.
        unsafe {
            self.view.stopLoading();
            self.view.setNavigationDelegate(None);
            self.view.setUIDelegate(None);
        }
        self.view.removeFromSuperview();
        self.window.close();
    }
}

/// What a page is waited for, and by whom.
#[derive(Default)]
struct Waiting {
    load: Cell<Option<Reply<()>>>,
    /// Why the load was refused here, which `WebKit` reports as one that was interrupted.
    refused: Cell<Option<&'static str>>,
}

impl Waiting {
    fn loaded(&self, result: Result<(), BrowserError>) {
        if let Some(reply) = self.load.take() {
            let _ = reply.send(result);
        }
    }

    fn failed(&self, error: &NSError) {
        if let Some(why) = self.refused.take() {
            self.loaded(Err(BrowserError::Blocked(why.to_owned())));
        } else if error.code() != CANCELLED {
            let why = error.localizedDescription().to_string();
            self.loaded(Err(BrowserError::Network(why)));
        }
    }
}

define_class!(
    // SAFETY: NSObject asks nothing of a subclass, and this one has no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "JianPageDelegate"]
    #[ivars = Waiting]
    struct Delegate;

    // SAFETY: NSObjectProtocol asks nothing.
    unsafe impl NSObjectProtocol for Delegate {}

    // SAFETY: the signatures are the protocol's.
    unsafe impl WKNavigationDelegate for Delegate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide(
            &self,
            _: &WKWebView,
            action: &WKNavigationAction,
            answer: &block2::DynBlock<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            // SAFETY: the action is WebKit's, alive for this call and on this thread.
            let (url, main) = unsafe {
                (
                    action.request().URL().and_then(|url| url.absoluteString()),
                    action
                        .targetFrame()
                        .is_some_and(|frame| frame.isMainFrame()),
                )
            };
            let allowed = url.is_some_and(|url| may_open(&url.to_string()));
            if !allowed && main {
                self.ivars().refused.set(Some(ONLY_WEB));
            }
            answer.call((if allowed {
                WKNavigationActionPolicy::Allow
            } else {
                WKNavigationActionPolicy::Cancel
            },));
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn decide_response(
            &self,
            _: &WKWebView,
            response: &WKNavigationResponse,
            answer: &block2::DynBlock<dyn Fn(WKNavigationResponsePolicy)>,
        ) {
            // SAFETY: the response is WebKit's, alive for this call and on this thread.
            let (shown, main) = unsafe { (response.canShowMIMEType(), response.isForMainFrame()) };
            if !shown && main {
                self.ivars().refused.set(Some(A_FILE));
            }
            answer.call((if shown {
                WKNavigationResponsePolicy::Allow
            } else {
                WKNavigationResponsePolicy::Cancel
            },));
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn finished(&self, _: &WKWebView, _: Option<&WKNavigation>) {
            self.ivars().loaded(Ok(()));
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn failed(&self, _: &WKWebView, _: Option<&WKNavigation>, error: &NSError) {
            self.ivars().failed(error);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn failed_early(&self, _: &WKWebView, _: Option<&WKNavigation>, error: &NSError) {
            self.ivars().failed(error);
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn died(&self, _: &WKWebView) {
            self.ivars().loaded(Err(BrowserError::Closed));
        }
    }

    // SAFETY: the signatures are the protocol's. What a page says in a dialog is dismissed: that is
    // what `WebKit` does when nobody implements them.
    unsafe impl WKUIDelegate for Delegate {
        /// No window is made. What a person follows opens in the page they have.
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn window(
            &self,
            view: &WKWebView,
            _: &WKWebViewConfiguration,
            action: &WKNavigationAction,
            _: &WKWindowFeatures,
        ) -> Option<Retained<WKWebView>> {
            // SAFETY: both are WebKit's, alive for this call and on this thread.
            unsafe {
                if action.navigationType() == WKNavigationType::LinkActivated {
                    view.loadRequest(&action.request());
                }
            }
            None
        }

        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        fn capture(
            &self,
            _: &WKWebView,
            _: &WKSecurityOrigin,
            _: &WKFrameInfo,
            _: WKMediaCaptureType,
            answer: &block2::DynBlock<dyn Fn(WKPermissionDecision)>,
        ) {
            answer.call((WKPermissionDecision::Deny,));
        }
    }
);

define_class!(
    // SAFETY: NSObject asks nothing of a subclass, and this one has no Drop.
    #[unsafe(super(NSObject))]
    #[name = "JianPrinted"]
    struct Printed;

    impl Printed {
        /// On whichever thread the operation ran, so it only says which page it was: what is of a
        /// page is of the main thread.
        #[unsafe(method(printOperationDidRun:success:contextInfo:))]
        fn done(&self, _: &NSPrintOperation, success: Bool, page: *mut c_void) {
            let (id, success) = (page.addr() as u64, success.as_bool());
            on_main(move || printed(id, success));
        }
    }
);

impl Delegate {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(Waiting::default());
        // SAFETY: NSObject's init, with the ivars set.
        unsafe { msg_send![super(this), init] }
    }
}

fn unsupported(why: &str) -> BrowserError {
    BrowserError::Unsupported(why.to_owned())
}

pub fn on_main(work: impl FnOnce() + Send + 'static) {
    DispatchQueue::main().exec_async(work);
}

fn page<T>(id: u64, reply: Reply<T>) -> Option<(Rc<Page>, Reply<T>)> {
    let found = PAGES.with_borrow(|pages| pages.get(&id).cloned());
    found.map(|page| (page, reply))
}

fn names() -> std::sync::MutexGuard<'static, BTreeSet<String>> {
    NAMES.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn has(name: &str) -> bool {
    names().contains(name)
}

fn named(name: &str) -> Option<Rc<Page>> {
    NAMED.with_borrow(|named| named.get(name).and_then(Weak::upgrade))
}

/// The page of that name, made now if there is none.
fn named_or_new(mtm: MainThreadMarker, name: String) -> Rc<Page> {
    if let Some(page) = named(&name) {
        return page;
    }
    let mut page = make(mtm);
    page.name = Some(name.clone());
    let page = Rc::new(page);
    names().insert(name.clone());
    NAMED.with_borrow_mut(|named| {
        named.retain(|_, page| page.strong_count() > 0);
        named.insert(name, Rc::downgrade(&page));
    });
    page
}

pub fn open(id: u64, name: Option<String>, reply: Reply<()>) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let page = match name {
        Some(name) => named_or_new(mtm, name),
        None => Rc::new(make(mtm)),
    };
    PAGES.with_borrow_mut(|pages| pages.insert(id, page));
    let _ = reply.send(Ok(()));
}

fn make(mtm: MainThreadMarker) -> Page {
    let delegate = Delegate::new(mtm);
    let frame = NSRect::new(NSPoint::ZERO, SIZE);
    // SAFETY: on the main thread; the configuration is whole before the view is made with it, and
    // the page keeps the delegate for as long as the view.
    let view = unsafe {
        let how = WKWebViewConfiguration::new(mtm);
        how.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(mtm));
        how.setApplicationNameForUserAgent(Some(&NSString::from_str(SAFARI)));
        how.setMediaTypesRequiringUserActionForPlayback(WKAudiovisualMediaTypes::All);
        let likes = how.preferences();
        // From macOS 14.
        if likes.respondsToSelector(sel!(setInactiveSchedulingPolicy:)) {
            likes.setInactiveSchedulingPolicy(WKInactiveSchedulingPolicy::None);
        }
        let view = WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), frame, &how);
        view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        view.setUIDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        view
    };
    let window = window(mtm);
    if let Some(content) = window.contentView() {
        // The view stays the size of the page in a window that is not.
        content.setAutoresizesSubviews(false);
        content.addSubview(&view);
    }
    view.setFrame(frame);
    Page {
        view,
        window,
        delegate,
        awake: Cell::new(0),
        name: None,
        shown: RefCell::default(),
    }
}

fn window(mtm: MainThreadMarker) -> Retained<NSWindow> {
    // SAFETY: on the main thread, and the window is not released by its close: it is held here.
    let window = unsafe {
        let window = NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            NSRect::new(NSPoint::ZERO, NSSize::new(1.0, 1.0)),
            NSWindowStyleMask::Borderless,
            NSBackingStoreType::Buffered,
            false,
        );
        window.setReleasedWhenClosed(false);
        window
    };
    window.setOpaque(false);
    window.setBackgroundColor(Some(&NSColor::clearColor()));
    window.setAlphaValue(0.0);
    window.setHasShadow(false);
    window.setIgnoresMouseEvents(true);
    window.setCanHide(false);
    window.setExcludedFromWindowsMenu(true);
    window.setSharingType(NSWindowSharingType::None);
    window.setLevel(NSFloatingWindowLevel);
    window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
    window
}

pub fn awake(id: u64, one_more: bool) {
    let Some(page) = PAGES.with_borrow(|pages| pages.get(&id).cloned()) else {
        return;
    };
    let before = page.awake.get();
    let now = if one_more {
        before + 1
    } else {
        before.saturating_sub(1)
    };
    page.awake.set(now);
    if (before == 0) != (now == 0) {
        page.settle();
    }
}

pub fn load(id: u64, url: &str, reply: Reply<()>) {
    let Some((page, reply)) = page(id, reply) else {
        return;
    };
    let Some(request) = request(url) else {
        let _ = reply.send(Err(BrowserError::Blocked("that is not an address".into())));
        return;
    };
    let waiting = page.delegate.ivars();
    waiting.refused.set(None);
    waiting.load.set(Some(reply));
    // SAFETY: on the main thread, where the view lives.
    unsafe { page.view.loadRequest(&request) };
}

fn request(url: &str) -> Option<Retained<NSURLRequest>> {
    // Parsed first, for a host in another alphabet, which is not percent-encoded.
    let parsed = url::Url::parse(url).map_or_else(|_| url.to_owned(), String::from);
    let address = NSURL::URLWithString(&NSString::from_str(&strict(&parsed)))?;
    Some(NSURLRequest::requestWithURL(&address))
}

/// `url` with nothing in it that `NSURL` has to encode. Given one such character, some versions of
/// macOS encode the whole address, what was encoded already included, and others refuse it: a
/// browser takes far more than RFC 3986 allows, as `|` and `{`.
fn strict(url: &str) -> String {
    // Brackets are of the host, where an IPv6 address has them, and nowhere else.
    let host = url.find("://").map_or(0, |at| {
        let from = at + 3;
        url[from..]
            .find(['/', '?', '#'])
            .map_or(url.len(), |end| from + end)
    });
    let (bytes, mut fragment) = (url.as_bytes(), false);
    let mut out = String::with_capacity(url.len());
    for (at, &byte) in bytes.iter().enumerate() {
        let fine = match byte {
            b'%' => bytes
                .get(at + 1..at + 3)
                .is_some_and(|two| two.iter().all(u8::is_ascii_hexdigit)),
            b'[' | b']' => at < host,
            b'#' => !std::mem::replace(&mut fragment, true),
            _ => byte.is_ascii_alphanumeric() || b"-._~:/?@!$&'()*+,;=".contains(&byte),
        };
        if fine {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

pub fn stop_loading(id: u64) {
    if let Some(page) = PAGES.with_borrow(|pages| pages.get(&id).cloned()) {
        page.delegate.ivars().load.set(None);
        // SAFETY: on the main thread, where the view lives.
        unsafe { page.view.stopLoading() };
    }
}

/// In a world of its own: the page can neither see the script nor change what it calls.
pub fn evaluate(id: u64, script: &str, reply: Reply<String>) {
    let (Some((page, reply)), Some(mtm)) = (page(id, reply), MainThreadMarker::new()) else {
        return;
    };
    let reply = Cell::new(Some(reply));
    let done = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
        let Some(reply) = reply.take() else { return };
        // SAFETY: each is null or an object that is alive for this call.
        let (value, error) = unsafe { (value.as_ref(), error.as_ref()) };
        let _ = reply.send(
            match (value.and_then(|v| v.downcast_ref::<NSString>()), error) {
                (Some(said), _) => Ok(said.to_string()),
                (None, Some(error)) if GONE.contains(&error.code()) => Err(BrowserError::Closed),
                (None, Some(error)) => Err(unsupported(&format!(
                    "the page's script failed: {}",
                    error.localizedDescription()
                ))),
                (None, None) => Ok("null".to_owned()),
            },
        );
    });
    // SAFETY: on the main thread; WebKit copies the block, and calls it there once.
    unsafe {
        page.view
            .evaluateJavaScript_inFrame_inContentWorld_completionHandler(
                &NSString::from_str(script),
                None,
                &WKContentWorld::defaultClientWorld(mtm),
                Some(&done),
            );
    }
}

pub fn screenshot(id: u64, reply: Reply<Vec<u8>>) {
    if let Some((page, reply)) = page(id, reply) {
        draw(
            &page,
            Some(SIZE.width / page.window.backingScaleFactor()),
            reply,
        );
    }
}

/// The page as it looks, `wide` points wide, or as wide as it is.
fn draw(page: &Page, wide: Option<f64>, reply: Reply<Vec<u8>>) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let reply = Cell::new(Some(reply));
    let done = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
        let Some(reply) = reply.take() else { return };
        // SAFETY: null or an image that is alive for this call.
        let drawn = unsafe { image.as_ref() }.and_then(png);
        let _ = reply.send(drawn.ok_or_else(|| unsupported("the page could not be drawn")));
    });
    // SAFETY: on the main thread; WebKit copies the block, and calls it there once.
    unsafe {
        let how = WKSnapshotConfiguration::new(mtm);
        how.setSnapshotWidth(wide.map(NSNumber::new_f64).as_deref());
        page.view
            .takeSnapshotWithConfiguration_completionHandler(Some(&how), &done);
    }
}

fn png(image: &NSImage) -> Option<Vec<u8>> {
    let bitmap = NSBitmapImageRep::imageRepWithData(&*image.TIFFRepresentation()?)?;
    // SAFETY: no properties are given, so none is of the wrong type.
    let data = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    Some(data.to_vec())
}

pub fn print(id: u64, to: &Path, reply: Reply<()>) {
    let Some((page, reply)) = page(id, reply) else {
        return;
    };
    if PRINTING.with_borrow(|printing| printing.contains_key(&id)) {
        let _ = reply.send(Err(unsupported("the page is already being printed")));
        return;
    }
    let to = NSURL::fileURLWithPath(&NSString::from_str(&to.to_string_lossy()));
    // SAFETY: the keys are AppKit's and each value is of the type its key asks for. The page, its
    // window and what the selector is of are held in PRINTING until it was called, and what it is
    // given is a number.
    unsafe {
        let how = NSMutableDictionary::<NSString, AnyObject>::new();
        let url: &AnyObject = &to;
        how.insert(NSPrintJobSavingURL, url);
        let info = NSPrintInfo::initWithDictionary(NSPrintInfo::alloc(), &how);
        info.setJobDisposition(NSPrintSaveJob);
        info.setHorizontalPagination(NSPrintingPaginationMode::Fit);
        info.setVerticalPagination(NSPrintingPaginationMode::Automatic);
        for set in [
            NSPrintInfo::setTopMargin,
            NSPrintInfo::setBottomMargin,
            NSPrintInfo::setLeftMargin,
            NSPrintInfo::setRightMargin,
        ] {
            set(&info, 0.0);
        }
        let operation = page.view.printOperationWithPrintInfo(&info);
        operation.setShowsPrintPanel(false);
        operation.setShowsProgressPanel(false);
        // Left to itself it has no size, and nothing is drawn.
        if let Some(view) = operation.view() {
            view.setFrame(NSRect::new(NSPoint::ZERO, info.paperSize()));
        }
        let tells: Retained<Printed> = msg_send![Printed::alloc(), init];
        PRINTING.with_borrow_mut(|printing| {
            let now = Printing {
                reply,
                _page: Rc::clone(&page),
                _tells: tells.clone(),
            };
            printing.insert(id, now);
        });
        operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
            &page.window,
            Some(&tells),
            Some(sel!(printOperationDidRun:success:contextInfo:)),
            std::ptr::without_provenance_mut(id as usize),
        );
    }
}

fn printed(id: u64, success: bool) {
    let Some(done) = PRINTING.with_borrow_mut(|printing| printing.remove(&id)) else {
        return;
    };
    let _ = done.reply.send(if success {
        Ok(())
    } else {
        Err(unsupported("the page could not be printed"))
    });
}

pub fn close(id: u64) {
    let page = PAGES.with_borrow_mut(|pages| pages.remove(&id));
    if let Some(page) = page {
        page.delegate.ivars().loaded(Err(BrowserError::Closed));
    }
}

/// What the person sees of a page, beside it.
pub fn state(name: &str) -> Option<State> {
    let page = named(name)?;
    let view = &page.view;
    // SAFETY: on the main thread, where the view lives.
    unsafe {
        Some(State {
            url: view
                .URL()
                .and_then(|url| url.absoluteString())
                .map_or_else(String::new, |url| url.to_string()),
            title: view.title().map_or_else(String::new, |t| t.to_string()),
            loading: view.isLoading(),
            back: view.canGoBack(),
            forward: view.canGoForward(),
        })
    }
}

/// Sends the page of that name somewhere, and makes it when there is none.
pub fn go(name: &str, url: &str) -> bool {
    let (Some(request), Some(mtm)) = (request(url), MainThreadMarker::new()) else {
        return false;
    };
    let page = named_or_new(mtm, name.to_owned());
    hold(name, &page);
    // SAFETY: on the main thread, where the view lives.
    unsafe { page.view.loadRequest(&request) };
    true
}

pub fn act(name: &str, act: Act) {
    let Some(page) = named(name) else { return };
    let view = &page.view;
    // SAFETY: on the main thread, where the view lives.
    unsafe {
        match act {
            Act::Back => drop(view.goBack()),
            Act::Forward => drop(view.goForward()),
            Act::Reload => drop(view.reload()),
            Act::Stop => view.stopLoading(),
        }
    }
}

/// The person's, and counted once more: what was to let go of it before no longer does.
fn hold(name: &str, page: &Rc<Page>) -> u64 {
    HELD.with_borrow_mut(|held| {
        let count = held.get(name).map_or(0, |(_, count)| *count) + 1;
        held.insert(name.to_owned(), (Rc::clone(page), count));
        count
    })
}

/// Shows the page of that name in a window of the app's and no other there. `at` is from the
/// window's top left, in points.
///
/// # Safety
/// `window` is an `NSWindow` that is alive.
pub unsafe fn show(name: &str, window: *mut c_void, at: [f64; 4]) -> bool {
    let Some(page) = named(name) else {
        return false;
    };
    // SAFETY: the caller's.
    let Some(window) = (unsafe { Retained::retain(window.cast::<NSWindow>()) }) else {
        return false;
    };
    hide_others(Some(name));
    hold(name, &page);
    let [left, top, wide, tall] = at;
    let content = window.contentView();
    let height = content
        .as_ref()
        .map_or(0.0, |view| view.bounds().size.height);
    let flipped = content.is_some_and(|view| view.isFlipped());
    let top = if flipped { top } else { height - top - tall };
    let frame = NSRect::new(NSPoint::new(left, top), NSSize::new(wide, tall));
    page.shown.replace(Some((window, frame)));
    page.settle();
    true
}

/// Takes away whatever is shown.
pub fn hide() {
    hide_others(None);
}

fn hide_others(but: Option<&str>) {
    let shown: Vec<(String, Rc<Page>)> = HELD.with_borrow(|held| {
        held.iter()
            .filter(|(name, (page, _))| Some(name.as_str()) != but && page.shown.borrow().is_some())
            .map(|(name, (page, _))| (name.clone(), Rc::clone(page)))
            .collect()
    });
    for (name, page) in shown {
        page.shown.replace(None);
        page.settle();
        let count = hold(&name, &page);
        let later = DispatchTime::try_from(KEPT).unwrap_or(DispatchTime::FOREVER);
        let _ = DispatchQueue::main().after(later, move || {
            let gone = HELD.with_borrow_mut(|held| {
                let same = held.get(&name).is_some_and(|(_, now)| *now == count);
                same.then(|| held.remove(&name)).flatten()
            });
            drop(gone);
        });
    }
}

/// The page as it looks, for what is to be drawn over it.
pub fn picture(name: &str, reply: Reply<Vec<u8>>) {
    if let Some(page) = named(name) {
        draw(&page, None, reply);
    }
}

/// Every page is closed, on the thread they live on.
pub fn end() {
    HELD.take();
    for page in PAGES.take().into_values() {
        page.delegate.ivars().loaded(Err(BrowserError::Closed));
    }
}

#[cfg(test)]
mod tests {
    use super::strict;

    #[test]
    fn an_address_is_encoded_once_and_only_where_it_must_be() {
        for (url, strictly) in [
            (
                "https://a.example/b%20c?d=%7C",
                "https://a.example/b%20c?d=%7C",
            ),
            (
                "https://a.example/b c?d=e|f{g}",
                "https://a.example/b%20c?d=e%7Cf%7Bg%7D",
            ),
            (
                "https://a.example/100%?x[0]=1#a#b",
                "https://a.example/100%25?x%5B0%5D=1#a%23b",
            ),
            ("http://[::1]:80/[x]", "http://[::1]:80/%5Bx%5D"),
            ("http://[::1]", "http://[::1]"),
            (
                "data:text/html,<b>%3C\u{e9}",
                "data:text/html,%3Cb%3E%3C%C3%A9",
            ),
        ] {
            assert_eq!(strict(url), strictly);
            assert_eq!(strict(strictly), strictly);
        }
    }
}
