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
use std::collections::HashMap;
use std::ffi::c_void;
use std::fmt::Write as _;
use std::path::Path;
use std::rc::Rc;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use jian_browser::{BrowserError, VIEWPORT};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use objc2_app_kit::{
    NSBackingStoreType, NSBitmapImageFileType, NSBitmapImageRep, NSColor, NSFloatingWindowLevel,
    NSImage, NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob,
    NSPrintingPaginationMode, NSWindow, NSWindowCollectionBehavior, NSWindowSharingType,
    NSWindowStyleMask,
};
use objc2_foundation::{
    NSDictionary, NSError, NSMutableDictionary, NSNumber, NSPoint, NSRect, NSSize, NSString, NSURL,
    NSURLRequest,
};
use objc2_web_kit::{
    WKAudiovisualMediaTypes, WKContentWorld, WKFrameInfo, WKInactiveSchedulingPolicy,
    WKMediaCaptureType, WKNavigation, WKNavigationAction, WKNavigationActionPolicy,
    WKNavigationDelegate, WKNavigationResponse, WKNavigationResponsePolicy, WKPermissionDecision,
    WKSecurityOrigin, WKSnapshotConfiguration, WKUIDelegate, WKWebView, WKWebViewConfiguration,
    WKWebsiteDataStore,
};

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

thread_local! {
    /// Only the main thread's has anything in it.
    static PAGES: RefCell<HashMap<u64, Rc<Page>>> = RefCell::default();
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
}

impl Drop for Page {
    fn drop(&mut self) {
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

    // SAFETY: the signatures are the protocol's. A page that asks for a window gets none, and what
    // it says in a dialog is dismissed: that is what WebKit does when nobody implements them.
    unsafe impl WKUIDelegate for Delegate {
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

pub fn open(id: u64, reply: Reply<()>) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let page = Rc::new(make(mtm));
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
    if before == 0 && now > 0 {
        // Without the app coming to the front, which is the person's.
        page.window.orderFrontRegardless();
    } else if before > 0 && now == 0 {
        page.window.orderOut(None);
    }
}

pub fn load(id: u64, url: &str, reply: Reply<()>) {
    let Some((page, reply)) = page(id, reply) else {
        return;
    };
    // Parsed first, for a host in another alphabet, which is not percent-encoded.
    let parsed = url::Url::parse(url).map_or_else(|_| url.to_owned(), String::from);
    let Some(address) = NSURL::URLWithString(&NSString::from_str(&strict(&parsed))) else {
        let _ = reply.send(Err(BrowserError::Blocked("that is not an address".into())));
        return;
    };
    let waiting = page.delegate.ivars();
    waiting.refused.set(None);
    waiting.load.set(Some(reply));
    // SAFETY: on the main thread, where the view lives.
    unsafe {
        page.view
            .loadRequest(&NSURLRequest::requestWithURL(&address))
    };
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
    let (Some((page, reply)), Some(mtm)) = (page(id, reply), MainThreadMarker::new()) else {
        return;
    };
    let reply = Cell::new(Some(reply));
    let done = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
        let Some(reply) = reply.take() else { return };
        // SAFETY: null or an image that is alive for this call.
        let drawn = unsafe { image.as_ref() }.and_then(png);
        let _ = reply.send(drawn.ok_or_else(|| unsupported("the page could not be drawn")));
    });
    let wide = SIZE.width / page.window.backingScaleFactor();
    // SAFETY: on the main thread; WebKit copies the block, and calls it there once.
    unsafe {
        let how = WKSnapshotConfiguration::new(mtm);
        how.setSnapshotWidth(Some(&NSNumber::new_f64(wide)));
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

/// Every page is closed, on the thread they live on.
pub fn end() {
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
