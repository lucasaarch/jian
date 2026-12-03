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
use std::ptr::NonNull;
use std::rc::Rc;
use std::time::{Duration, Instant};

use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchTime};
use jian_browser::Who;
use jian_browser::act::{Input, Key};
use jian_browser::{BrowserError, VIEWPORT};
use jian_computer_use::{Look, Point};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{
    AnyThread, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class,
    msg_send, sel,
};
use objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSBackingStoreType, NSBitmapImageFileType, NSBitmapImageRep,
    NSColor, NSEvent, NSEventMask, NSEventModifierFlags, NSEventType, NSFloatingWindowLevel,
    NSImage, NSModalResponse, NSModalResponseOK, NSOpenPanel, NSPasteboard, NSPasteboardTypePNG,
    NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob, NSPrintingPaginationMode,
    NSView, NSWindow, NSWindowCollectionBehavior, NSWindowOcclusionState, NSWindowOrderingMode,
    NSWindowSharingType, NSWindowStyleMask,
};
use objc2_foundation::{
    NSArray, NSData, NSDate, NSDictionary, NSError, NSHTTPCookie, NSHTTPCookieDomain,
    NSHTTPCookieExpires, NSHTTPCookieName, NSHTTPCookiePath, NSHTTPCookieSameSiteLax,
    NSHTTPCookieSameSitePolicy, NSHTTPCookieSameSiteStrict, NSHTTPCookieSecure, NSHTTPCookieValue,
    NSHTTPURLResponse, NSMutableDictionary, NSNotFound, NSNumber, NSPoint, NSProcessInfo, NSRange,
    NSRect, NSSet, NSSize, NSString, NSURL, NSURLRequest, NSUUID,
};
use objc2_web_kit::{
    WKAudiovisualMediaTypes, WKContentWorld, WKDownload, WKFrameInfo, WKInactiveSchedulingPolicy,
    WKMediaCaptureType, WKNavigation, WKNavigationAction, WKNavigationActionPolicy,
    WKNavigationDelegate, WKNavigationResponse, WKNavigationResponsePolicy, WKNavigationType,
    WKOpenPanelParameters, WKPermissionDecision, WKSecurityOrigin, WKSnapshotConfiguration,
    WKUIDelegate, WKWebView, WKWebViewConfiguration, WKWebsiteDataStore, WKWebsiteDataTypeCookies,
    WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeFetchCache, WKWebsiteDataTypeIndexedDBDatabases,
    WKWebsiteDataTypeLocalStorage, WKWebsiteDataTypeMemoryCache,
    WKWebsiteDataTypeServiceWorkerRegistrations, WKWebsiteDataTypeSessionStorage, WKWindowFeatures,
};
use rustix::process::{Pid, Signal, kill_process};
use tokio::sync::oneshot;

use crate::cookies::Cookie;
use crate::panel::Act;
use crate::pointer::Pointer;
use crate::session::{A_FILE, ONLY_WEB, Reply, may_open};
use crate::{downloads, tabs};

/// What Safari adds to the name every web view says it has. Sites refuse one that says less.
const SAFARI: &str = "Version/18.5 Safari/605.1.15";
/// `NSURLErrorCancelled`: the page moved on before it had loaded, and what it moved to follows.
const CANCELLED: isize = -999;
/// `WebKitErrorFrameLoadInterruptedByPolicyChange`: it went on somewhere else, as a link opened in a
/// tab of its own does. When the load was refused, why was known before this.
const INTERRUPTED: isize = 102;
/// `WKErrorWebContentProcessTerminated` and `WKErrorWebViewInvalidated`.
const GONE: [isize; 2] = [2, 3];
/// The pixels are one per point in a picture, whatever the screen has.
const SIZE: NSSize = NSSize {
    width: VIEWPORT.0 as f64,
    height: VIEWPORT.1 as f64,
};

/// How long a page that was closed has to end by itself.
const CLOSES: Duration = Duration::from_millis(500);
/// How long a press that opens a page waits for `WebKit` to ask for it. It asks a round trip to the
/// page's process after it said the page is to open, which a slow Mac takes longer than the act
/// waits for anything to begin; without the wait the agent stays on the page it pressed in.
const OPENS: Duration = Duration::from_secs(2);
/// How often it looks meanwhile.
const OPENS_LOOK: Duration = Duration::from_millis(50);

thread_local! {
    /// Only the main thread's has anything in these. What the gateway has open.
    static PAGES: RefCell<HashMap<u64, Rc<Page>>> = RefCell::default();
    /// The logins of those agents whose are not kept on disk.
    static STORES: RefCell<HashMap<String, Retained<WKWebsiteDataStore>>> = RefCell::default();
    static PRINTING: RefCell<HashMap<u64, Printing>> = RefCell::default();
}

/// A page while it is printed, with what must be there until it is: the operation keeps neither its
/// window nor the one it tells.
struct Printing {
    reply: Reply<()>,
    _page: Rc<Page>,
    _tells: Retained<Printed>,
}

pub struct Page {
    view: Retained<WKWebView>,
    window: Retained<NSWindow>,
    delegate: Retained<Delegate>,
    /// How many are reading it.
    awake: Cell<u32>,
    /// Where the person has it in front of them.
    shown: RefCell<Option<Spot>>,
    /// Whether it is under what else is in that window.
    under: Cell<bool>,
    /// The agent's, over what the page draws.
    pointer: Pointer,
}

/// Where the person has a page: a window of the app's, where in it, and whether it is under what else
/// is there. The app's own view is drawn through where it leaves a hole, so under it the page is as
/// it was, and what the app draws is over it.
pub type Spot = (Retained<NSWindow>, NSRect, bool);

/// Where a page is, and what can be done with it.
pub struct Now {
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub back: bool,
    pub forward: bool,
}

impl Page {
    pub fn view(&self) -> Retained<WKWebView> {
        self.view.clone()
    }

    pub fn now(&self) -> Now {
        let view = &self.view;
        // SAFETY: on the main thread, where the view lives.
        unsafe {
            Now {
                url: view
                    .URL()
                    .and_then(|url| url.absoluteString())
                    .map_or_else(String::new, |url| url.to_string()),
                title: view.title().map_or_else(String::new, |t| t.to_string()),
                loading: view.isLoading(),
                back: view.canGoBack(),
                forward: view.canGoForward(),
            }
        }
    }

    /// `false` for what is no address. `quiet` when it is not the person who goes there.
    pub fn go(&self, url: &str, quiet: bool) -> bool {
        let Some(request) = request(url) else {
            return false;
        };
        self.delegate.ivars().quiet.set(quiet);
        // SAFETY: on the main thread, where the view lives.
        unsafe { self.view.loadRequest(&request) };
        true
    }

    pub fn act(&self, act: Act) {
        let view = &self.view;
        // SAFETY: on the main thread, where the view lives.
        unsafe {
            match act {
                Act::Back => drop(view.goBack()),
                Act::Forward => drop(view.goForward()),
                Act::Reload => drop(view.reload()),
                Act::ReloadAll => drop(view.reloadFromOrigin()),
                Act::Stop => view.stopLoading(),
            }
        }
    }

    /// Does something to the view, and leaves the keys of its window with what had them.
    fn keeping_keys(&self, work: impl FnOnce(&WKWebView)) {
        let window = self.view.window();
        let before = window.as_ref().and_then(|window| window.firstResponder());
        work(&self.view);
        if let (Some(window), Some(before)) = (window, before)
            && window.firstResponder().as_ref() != Some(&before)
        {
            window.makeFirstResponder(Some(&before));
        }
    }

    fn mouse(&self, kind: NSEventType, (x, y): (f64, f64)) {
        let view = &self.view;
        let tall = view.bounds().size.height;
        let at = NSPoint::new(x, if view.isFlipped() { y } else { tall - y });
        let moved = kind == NSEventType::MouseMoved;
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            kind,
            view.convertPoint_toView(at, None),
            NSEventModifierFlags::empty(),
            NSProcessInfo::processInfo().systemUptime(),
            view.window().map_or(0, |window| window.windowNumber()),
            None,
            0,
            isize::from(!moved),
            f32::from(u8::from(kind == NSEventType::LeftMouseDown)),
        );
        let Some(event) = event else { return };
        self.keeping_keys(|view| match kind {
            NSEventType::LeftMouseDown => view.mouseDown(&event),
            NSEventType::LeftMouseUp => view.mouseUp(&event),
            _ => view.mouseMoved(&event),
        });
    }

    fn press(&self, key: Key) {
        // What the system calls each, and what it writes.
        let (code, writes) = match key {
            Key::Enter => (36, "\r"),
            Key::Escape => (53, "\u{1b}"),
            Key::Tab => (48, "\t"),
            Key::Backspace => (51, "\u{7f}"),
            Key::Space => (49, " "),
            Key::Up => (126, "\u{f700}"),
            Key::Down => (125, "\u{f701}"),
            Key::Left => (123, "\u{f702}"),
            Key::Right => (124, "\u{f703}"),
        };
        let writes = NSString::from_str(writes);
        for kind in [NSEventType::KeyDown, NSEventType::KeyUp] {
            let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                kind,
                NSPoint::ZERO,
                NSEventModifierFlags::empty(),
                NSProcessInfo::processInfo().systemUptime(),
                self.view.window().map_or(0, |window| window.windowNumber()),
                None,
                &writes,
                &writes,
                false,
                code,
            );
            let Some(event) = event else { continue };
            self.keeping_keys(|view| {
                if kind == NSEventType::KeyDown {
                    view.keyDown(&event);
                } else {
                    view.keyUp(&event);
                }
            });
        }
    }

    /// Where the agent's pointer is.
    pub fn pointer_tip(&self) -> Option<(f64, f64)> {
        self.pointer.tip().map(|at| (at.x, at.y))
    }

    /// Puts it before the person, or away from them.
    pub fn show(&self, place: Option<Spot>) {
        if place.is_none() && self.shown.borrow().is_none() {
            return;
        }
        self.shown.replace(place);
        self.settle();
    }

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
        let (window, frame, under) = match &*shown {
            Some((window, frame, under)) if !awake || seen(window) => (window, *frame, *under),
            _ => (&self.window, NSRect::new(NSPoint::ZERO, SIZE), false),
        };
        let Some(content) = window.contentView() else {
            return;
        };
        // SAFETY: on the main thread, where the views are.
        let there = unsafe { self.view.superview() };
        let moves = there.is_none_or(|there| !std::ptr::eq(&raw const *there, &raw const *content));
        // One that only goes under, or comes back, stays in its window, and hears nothing of it.
        if self.under.replace(under) != under || moves {
            let order = if under {
                NSWindowOrderingMode::Below
            } else {
                NSWindowOrderingMode::Above
            };
            content.addSubview_positioned_relativeTo(&self.view, order, None);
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

impl Page {
    /// Whether it was anywhere yet. Its address does not say: it is that of where it is being sent.
    pub fn was_somewhere(&self) -> bool {
        // SAFETY: on the main thread, where the view is.
        unsafe { self.view.backForwardList().currentItem() }.is_some()
    }

    /// The process the page runs in, or 0.
    fn process(&self) -> i32 {
        let of = sel!(_webProcessIdentifier);
        if !self.view.respondsToSelector(of) {
            return 0;
        }
        // SAFETY: the view has it, and it takes nothing and gives a `pid_t`.
        unsafe { msg_send![&self.view, _webProcessIdentifier] }
    }
}

/// A page that runs a script with no end goes on with it for ten seconds after it is closed, with a
/// whole core, as its process only then notices. One that answers is gone, or at rest, long before.
fn end_if_stuck(process: i32) {
    let Some(process) = (process > 0).then(|| Pid::from_raw(process)).flatten() else {
        return;
    };
    let when = DispatchTime::try_from(CLOSES).unwrap_or(DispatchTime::NOW);
    let _ = DispatchQueue::main().after(when, move || {
        // A page that another opened has its process too.
        let mut open = PAGES.with_borrow(|pages| pages.values().cloned().collect::<Vec<_>>());
        open.extend(tabs::pages());
        if open
            .iter()
            .all(|page| page.process() != process.as_raw_pid())
        {
            // It is most often gone, which is no trouble.
            let _ = kill_process(process, Signal::KILL);
        }
    });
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
    /// The tab it is of: the conversation, and which of its.
    tab: RefCell<Option<(String, u64)>>,
    /// Whether it is going where the person did not send it.
    quiet: Cell<bool>,
    /// Whether an agent is doing something in it. What the page asks then is not asked of anybody.
    acting: Cell<bool>,
    /// What there is to tell of what came of it, a sentence each.
    told: RefCell<Vec<String>>,
    /// What it opened meanwhile.
    opened: RefCell<Option<Rc<Page>>>,
    /// Whether what the agent did is opening a page that was not asked for yet.
    opening: Cell<bool>,
}

impl Waiting {
    fn loaded(&self, result: Result<(), BrowserError>) {
        if let Some(reply) = self.load.take() {
            let _ = reply.send(result);
        }
    }

    fn failed(&self, error: &NSError) {
        self.quiet.set(false);
        let why = if let Some(why) = self.refused.take() {
            self.loaded(Err(BrowserError::Blocked(why.to_owned())));
            why.to_owned()
        } else if error.code() == CANCELLED || error.code() == INTERRUPTED {
            return;
        } else {
            let why = error.localizedDescription().to_string();
            self.loaded(Err(BrowserError::Network(why.clone())));
            why
        };
        if let Some((name, id)) = self.tab() {
            tabs::failed(&name, id, &why);
        }
    }

    fn tab(&self) -> Option<(String, u64)> {
        self.tab.borrow().clone()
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
            view: &WKWebView,
            action: &WKNavigationAction,
            answer: &block2::DynBlock<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            // SAFETY: the action is WebKit's, alive for this call and on this thread.
            let (url, main, new, aside) = unsafe {
                (
                    action.request().URL().and_then(|url| url.absoluteString()),
                    action
                        .targetFrame()
                        .is_some_and(|frame| frame.isMainFrame()),
                    action.targetFrame().is_none(),
                    action.navigationType() == WKNavigationType::LinkActivated
                        && action
                            .modifierFlags()
                            .contains(NSEventModifierFlags::Command),
                )
            };
            let url = url.map_or_else(String::new, |url| url.to_string());
            let allowed = may_open(&url);
            // SAFETY: as above. What a page says is to be kept, and not gone to.
            if allowed && unsafe { action.shouldPerformDownload() } {
                let may = self.may_fetch(view);
                if !may && main {
                    self.ivars().refused.set(Some(A_FILE));
                }
                answer.call((if may {
                    WKNavigationActionPolicy::Download
                } else {
                    WKNavigationActionPolicy::Cancel
                },));
                return;
            }
            if let (true, true, Some((name, _))) = (allowed, aside, self.ivars().tab()) {
                tabs::behind(&name, &url);
                answer.call((WKNavigationActionPolicy::Cancel,));
                return;
            }
            if !allowed && main {
                self.ivars().refused.set(Some(ONLY_WEB));
            }
            let of = self.ivars();
            if allowed && new && of.acting.get() && of.tab().is_some() {
                of.opening.set(true);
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
            view: &WKWebView,
            response: &WKNavigationResponse,
            answer: &block2::DynBlock<dyn Fn(WKNavigationResponsePolicy)>,
        ) {
            // SAFETY: the response is WebKit's, alive for this call and on this thread.
            let (shown, main, what) = unsafe {
                (
                    response.canShowMIMEType(),
                    response.isForMainFrame(),
                    response.response(),
                )
            };
            let kept = what.downcast::<NSHTTPURLResponse>().is_ok_and(|http| {
                let how = http.valueForHTTPHeaderField(&NSString::from_str("Content-Disposition"));
                how.is_some_and(|how| {
                    how.to_string()
                        .trim_start()
                        .to_lowercase()
                        .starts_with("attachment")
                })
            });
            let policy = if shown && !kept {
                WKNavigationResponsePolicy::Allow
            } else if self.may_fetch(view) {
                WKNavigationResponsePolicy::Download
            } else {
                if main {
                    self.ivars().refused.set(Some(A_FILE));
                }
                WKNavigationResponsePolicy::Cancel
            };
            answer.call((policy,));
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        fn fetches(&self, _: &WKWebView, _: &WKNavigationAction, download: &WKDownload) {
            self.fetch(download);
        }

        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        fn fetches_response(&self, _: &WKWebView, _: &WKNavigationResponse, download: &WKDownload) {
            self.fetch(download);
        }

        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        fn started(&self, _: &WKWebView, _: Option<&WKNavigation>) {
            if let Some((name, id)) = self.ivars().tab() {
                tabs::started(&name, id);
            }
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn finished(&self, view: &WKWebView, _: Option<&WKNavigation>) {
            let quiet = self.ivars().quiet.take();
            if let Some((name, id)) = self.ivars().tab() {
                // SAFETY: the view is WebKit's, alive for this call and on this thread.
                let (url, title) = unsafe {
                    (
                        view.URL().and_then(|url| url.absoluteString()),
                        view.title(),
                    )
                };
                let url = url.map_or_else(String::new, |url| url.to_string());
                let title = title.map_or_else(String::new, |title| title.to_string());
                tabs::finished(&name, id, &url, &title, quiet);
            }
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
            if let Some((name, id)) = self.ivars().tab() {
                tabs::failed(&name, id, "The page stopped working.");
            }
        }
    }

    // SAFETY: the signatures are the protocol's. What a page says in a dialog while nobody has it
    // in front of them is dismissed.
    unsafe impl WKUIDelegate for Delegate {
        /// What a person has a page open is a tab beside it. `WebKit` asks for no other: a page that
        /// opens one by itself is not let to.
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn window(
            &self,
            _: &WKWebView,
            how: &WKWebViewConfiguration,
            _: &WKNavigationAction,
            _: &WKWindowFeatures,
        ) -> Option<Retained<WKWebView>> {
            self.ivars().tab().map(|(name, id)| {
                let page = tabs::beside(MainThreadMarker::from(self), &name, id, how);
                let view = page.view();
                if self.ivars().acting.get() {
                    self.ivars().opened.replace(Some(page));
                }
                view
            })
        }

        #[unsafe(method(webViewDidClose:))]
        fn closed(&self, _: &WKWebView) {
            if let Some((name, id)) = self.ivars().tab() {
                // Not from the page's own call, which closing it would end.
                on_main(move || tabs::close(&name, id));
            }
        }

        #[unsafe(method(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:))]
        fn alert(
            &self,
            view: &WKWebView,
            message: &NSString,
            _: &WKFrameInfo,
            answer: &block2::DynBlock<dyn Fn()>,
        ) {
            let answer = answer.copy();
            self.ask(view, message, false, move |_| answer.call(()));
        }

        #[unsafe(method(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:))]
        fn confirm(
            &self,
            view: &WKWebView,
            message: &NSString,
            _: &WKFrameInfo,
            answer: &block2::DynBlock<dyn Fn(Bool)>,
        ) {
            let answer = answer.copy();
            self.ask(view, message, true, move |yes| {
                answer.call((Bool::new(yes),));
            });
        }

        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn choose_files(
            &self,
            view: &WKWebView,
            how: &WKOpenPanelParameters,
            _: &WKFrameInfo,
            answer: &block2::DynBlock<dyn Fn(*mut NSArray<NSURL>)>,
        ) {
            let acting = self.ivars().acting.get();
            let Some(window) = before_a_person(view).filter(|_| !acting) else {
                answer.call((std::ptr::null_mut(),));
                return;
            };
            let answer = answer.copy();
            let panel = NSOpenPanel::openPanel(MainThreadMarker::from(self));
            // SAFETY: the parameters are WebKit's, alive for this call and on this thread.
            unsafe {
                panel.setAllowsMultipleSelection(how.allowsMultipleSelection());
                panel.setCanChooseDirectories(how.allowsDirectories());
            }
            let chosen = panel.clone();
            let done = RcBlock::new(move |said: NSModalResponse| {
                let urls = (said == NSModalResponseOK).then(|| chosen.URLs());
                answer.call((urls.as_deref().map_or(std::ptr::null_mut(), |urls| {
                    std::ptr::from_ref(urls).cast_mut()
                }),));
            });
            panel.beginSheetModalForWindow_completionHandler(&window, &done);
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

/// The window a page is in, when that is one of the app's and somebody has it in sight.
fn before_a_person(view: &WKWebView) -> Option<Retained<NSWindow>> {
    let window = view.window()?;
    (window.isVisible() && window.alphaValue() > 0.0).then_some(window)
}

impl Delegate {
    fn new(mtm: MainThreadMarker, tab: Option<(String, u64)>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(Waiting {
            tab: RefCell::new(tab),
            ..Waiting::default()
        });
        // SAFETY: NSObject's init, with the ivars set.
        unsafe { msg_send![super(this), init] }
    }

    /// Whether the page may bring a file: to who has it in front of them, or to who asked the agent
    /// for what it is doing there. One that an agent or the app only went to brings nothing.
    fn may_fetch(&self, view: &WKWebView) -> bool {
        let of = self.ivars();
        let person = before_a_person(view).is_some() && !of.quiet.get();
        of.tab.borrow().is_some() && (of.acting.get() || person) && downloads::room()
    }

    fn fetch(&self, download: &WKDownload) {
        let Some((name, id)) = self.ivars().tab() else {
            return;
        };
        // SAFETY: the download is WebKit's, alive for this call and on this thread.
        let from = unsafe { download.originalRequest() };
        let from = from.and_then(|from| from.URL()?.absoluteString());
        let from = from.map_or_else(String::new, |from| from.to_string());
        let tell = self.ivars().acting.get().then(|| {
            let told = self.retain();
            Box::new(move |name: &str| {
                let says = format!("It is bringing {name:?} into the person's downloads.");
                told.ivars().told.borrow_mut().push(says);
            }) as Box<dyn FnOnce(&str)>
        });
        let mtm = MainThreadMarker::from(self);
        downloads::begin(mtm, download, tabs::agent_of(&name), &from, tell);
        // Not from the page's own call, as it may be closed for it.
        on_main(move || tabs::stayed(&name, id));
    }

    /// What a page asks, of who has it in front of them. `no` when nobody has.
    fn ask(&self, view: &WKWebView, says: &NSString, no: bool, answer: impl Fn(bool) + 'static) {
        if self.ivars().acting.get() {
            let asked = format!(
                "The page asked {:?}, and was answered no.",
                says.to_string()
            );
            self.ivars().told.borrow_mut().push(asked);
            return answer(false);
        }
        let Some(window) = before_a_person(view) else {
            return answer(false);
        };
        let alert = NSAlert::new(MainThreadMarker::from(self));
        // SAFETY: on the main thread, where the view lives.
        let host = unsafe { view.URL() }.and_then(|url| url.host());
        alert.setMessageText(&host.unwrap_or_else(|| NSString::from_str("This page says")));
        alert.setInformativeText(says);
        alert.addButtonWithTitle(&NSString::from_str("OK"));
        if no {
            alert.addButtonWithTitle(&NSString::from_str("Cancel"));
        }
        let done = RcBlock::new(move |said: NSModalResponse| {
            answer(said == NSAlertFirstButtonReturn);
        });
        alert.beginSheetModalForWindow_completionHandler(&window, Some(&done));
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

pub fn open(id: u64, name: Option<String>, reply: Reply<()>) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    // Where the tab was is not where the agent is about to go.
    let page = match name {
        Some(name) => tabs::for_agent(mtm, &name).0,
        None => Rc::new(make(mtm, None, "", None)),
    };
    PAGES.with_borrow_mut(|pages| pages.insert(id, page));
    let _ = reply.send(Ok(()));
}

/// What the person has in front of them, if anything: where it has yet to go, as a page that was let
/// go of is made again, or nothing more when it is there.
pub fn front(id: u64, name: &str, reply: Reply<Option<String>>) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let found = tabs::for_reading(mtm, name).map(|(page, url)| {
        PAGES.with_borrow_mut(|pages| pages.insert(id, page));
        url.unwrap_or_default()
    });
    let _ = reply.send(Ok(found));
}

/// An agent's id as the system names what it keeps of it: its 32 digits, in the groups of a UUID.
fn store_id(agent: &str) -> Option<String> {
    let digits = agent.rsplit('_').next()?;
    let hex = digits.len() == 32 && digits.bytes().all(|byte| byte.is_ascii_hexdigit());
    hex.then(|| {
        [0..8, 8..12, 12..16, 16..20, 20..32]
            .map(|part| &digits[part])
            .join("-")
    })
}

/// Where the logins of an agent are, and what sites keep. On disk, from macOS 14.
fn store(mtm: MainThreadMarker, agent: &str) -> Retained<WKWebsiteDataStore> {
    let able = WKWebsiteDataStore::class().class_method(sel!(dataStoreForIdentifier:));
    let id = store_id(agent)
        .filter(|_| able.is_some())
        .and_then(|id| NSUUID::from_string(&NSString::from_str(&id)));
    // SAFETY: on the main thread, and the one that is not of every macOS is there.
    unsafe {
        match id {
            Some(id) => WKWebsiteDataStore::dataStoreForIdentifier(&id, mtm),
            None => STORES.with_borrow_mut(|stores| {
                let new = || WKWebsiteDataStore::nonPersistentDataStore(mtm);
                stores.entry(agent.to_owned()).or_insert_with(new).clone()
            }),
        }
    }
}

/// A page of a tab, whose logins are the agent's, or of none, which has none. `how` is `WebKit`'s,
/// for one that another page opened.
pub fn make(
    mtm: MainThreadMarker,
    tab: Option<(String, u64)>,
    agent: &str,
    how: Option<&WKWebViewConfiguration>,
) -> Page {
    let of_tab = tab.is_some();
    let delegate = Delegate::new(mtm, tab);
    let frame = NSRect::new(NSPoint::ZERO, SIZE);
    // SAFETY: on the main thread; the configuration is whole before the view is made with it, and
    // the page keeps the delegate for as long as the view.
    let view = unsafe {
        let how = how.map_or_else(
            || {
                let how = WKWebViewConfiguration::new(mtm);
                let store = if of_tab {
                    store(mtm, agent)
                } else {
                    WKWebsiteDataStore::nonPersistentDataStore(mtm)
                };
                how.setWebsiteDataStore(&store);
                how.setApplicationNameForUserAgent(Some(&NSString::from_str(SAFARI)));
                how.setMediaTypesRequiringUserActionForPlayback(WKAudiovisualMediaTypes::All);
                how
            },
            Message::retain,
        );
        let likes = how.preferences();
        likes.setJavaScriptCanOpenWindowsAutomatically(false);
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
        shown: RefCell::default(),
        under: Cell::new(false),
        pointer: Pointer::default(),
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
    waiting.quiet.set(true);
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

/// How long the parts of a click are apart, as a hand's are.
const CLICK_PARTS: Duration = Duration::from_millis(30);

/// A click or a key as the system makes them, of the page alone: it takes the mouse from nobody, and
/// the keys of the window stay where the person has them.
pub fn input(id: u64, input: Input, reply: Reply<bool>) {
    let Some((page, reply)) = page(id, reply) else {
        return;
    };
    page.delegate.ivars().acting.set(true);
    page.settle();
    match input {
        Input::Click { x, y } => moved(id, Point { x, y }, move || {
            let mut parts = vec![
                NSEventType::LeftMouseUp,
                NSEventType::LeftMouseDown,
                NSEventType::MouseMoved,
            ];
            flash(id);
            click(id, (x, y), move || parts.pop(), reply);
        }),
        Input::Point { x, y, press } => moved(id, Point { x, y }, move || {
            if press {
                flash(id);
            }
            let _ = reply.send(Ok(true));
        }),
        Input::Text(text) => {
            page.keeping_keys(|view| {
                let nowhere = NSRange::new(NSNotFound as usize, 0);
                let text = NSString::from_str(&text);
                // SAFETY: a web view is a client of what the system types, whose method this is.
                let () = unsafe { msg_send![view, insertText: &*text, replacementRange: nowhere] };
            });
            let _ = reply.send(Ok(true));
        }
        Input::Key(key) => {
            page.press(key);
            let _ = reply.send(Ok(true));
        }
    }
}

/// The parts of a click, one after another. The page is looked for at each: it may be gone by then.
/// Moves the page's pointer there, and goes on once it is.
fn moved(id: u64, to: Point, then: impl FnOnce() + Send + 'static) {
    let page = PAGES.with_borrow(|pages| pages.get(&id).cloned());
    let (Some(page), Some(mtm)) = (page, MainThreadMarker::new()) else {
        return;
    };
    let seen = page.shown.borrow().is_some();
    let way = page.pointer.way(mtm, &page.view, to, seen);
    walk(id, way.into_iter(), then);
}

fn walk(
    id: u64,
    mut way: impl Iterator<Item = (Point, Duration)> + Send + 'static,
    then: impl FnOnce() + Send + 'static,
) {
    // Whoever waits is told by the drop of what they wait for, if the page is gone.
    let Some(page) = PAGES.with_borrow(|pages| pages.get(&id).cloned()) else {
        return;
    };
    let Some((at, rest)) = way.next() else {
        then();
        return;
    };
    page.pointer.place(at);
    let when = DispatchTime::try_from(rest).unwrap_or(DispatchTime::NOW);
    let _ = DispatchQueue::main().after(when, move || walk(id, way, then));
}

fn flash(id: u64) {
    if let Some(page) = PAGES.with_borrow(|pages| pages.get(&id).cloned()) {
        page.pointer.flash();
    }
}

/// Whose pointer is over the page from here on.
pub fn dress(id: u64, who: &Who) {
    if let Some(page) = PAGES.with_borrow(|pages| pages.get(&id).cloned()) {
        let look = Look::new(Some(&who.name), Some(&who.color));
        page.pointer.dress(look);
    }
}

/// The agent is done with the page: its pointer leaves it.
pub fn leave(id: u64) {
    if let Some(page) = PAGES.with_borrow(|pages| pages.get(&id).cloned()) {
        page.pointer.leave();
    }
}

fn click(
    id: u64,
    at: (f64, f64),
    mut next: impl FnMut() -> Option<NSEventType> + Send + 'static,
    reply: Reply<bool>,
) {
    let Some((page, reply)) = page(id, reply) else {
        return;
    };
    let Some(kind) = next() else {
        let _ = reply.send(Ok(true));
        return;
    };
    page.mouse(kind, at);
    let when = DispatchTime::try_from(CLICK_PARTS).unwrap_or(DispatchTime::NOW);
    let _ = DispatchQueue::main().after(when, move || click(id, at, next, reply));
}

/// Goes on in the page that the one of that number opened, if it did.
///
/// The click is over for the page only once its process took every part of it: `WebKit` holds the
/// next part until the one before is answered. By then the page has said whether it opens another,
/// and only then is that waited for, at most `OPENS`.
pub fn follow(id: u64, reply: Reply<()>) {
    let Some((page, reply)) = page(id, reply) else {
        return;
    };
    let until = Instant::now() + OPENS;
    let after = sel!(_doAfterProcessingAllPendingMouseEvents:);
    if !page.view.respondsToSelector(after) {
        goes_on(id, until, reply);
        return;
    }
    let reply = Cell::new(Some(reply));
    let then = RcBlock::new(move || {
        if let Some(reply) = reply.take() {
            goes_on(id, until, reply);
        }
    });
    // SAFETY: the view has it, and it takes a block of no arguments that it copies and calls on
    // the main thread once.
    let () = unsafe { msg_send![&page.view, _doAfterProcessingAllPendingMouseEvents: &*then] };
}

fn goes_on(id: u64, until: Instant, reply: Reply<()>) {
    let Some((page, reply)) = page(id, reply) else {
        return;
    };
    let waiting = page.delegate.ivars();
    if waiting.opening.get() && waiting.opened.borrow().is_none() && Instant::now() < until {
        let when = DispatchTime::try_from(OPENS_LOOK).unwrap_or(DispatchTime::NOW);
        let _ = DispatchQueue::main().after(when, move || goes_on(id, until, reply));
        return;
    }
    waiting.opening.set(false);
    if let Some(opened) = page.delegate.ivars().opened.take() {
        let to = opened.delegate.ivars();
        to.acting.set(page.delegate.ivars().acting.take());
        if let (Some((name, from)), Some((_, to))) = (page.delegate.ivars().tab(), to.tab()) {
            tabs::moved(&name, from, to);
        }
        // What was awake of the one is of the other: each is let go of by the number.
        opened.awake.set(page.awake.replace(0));
        page.pointer.follow(&opened.pointer);
        page.settle();
        opened.settle();
        PAGES.with_borrow_mut(|pages| pages.insert(id, opened));
    }
    let _ = reply.send(Ok(()));
}

/// What was done is over. What the page asked meanwhile.
pub fn rest(id: u64, reply: Reply<Option<String>>) {
    if let Some((page, reply)) = page(id, reply) {
        let waiting = page.delegate.ivars();
        waiting.acting.set(false);
        waiting.opening.set(false);
        waiting.opened.take();
        let of = Rc::downgrade(&page);
        let of = dispatch2::MainThreadBound::new(of, MainThreadMarker::from(&*page.delegate));
        page.pointer.rests(move |turn| {
            let page = MainThreadMarker::new().and_then(|mtm| of.get(mtm).upgrade());
            if let Some(page) = page {
                page.pointer.faint(turn);
            }
        });
        let told = waiting.told.take().join("\n");
        let _ = reply.send(Ok(Some(told).filter(|told| !told.is_empty())));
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
pub fn draw(page: &Page, wide: Option<f64>, reply: Reply<Vec<u8>>) {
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
        // Here too: one that is being printed is let go of when that ends, which may be never.
        end_if_stuck(page.process());
    }
}

/// Puts a picture where it can be pasted from.
pub fn copy_png(png: &[u8]) -> bool {
    let board = NSPasteboard::generalPasteboard();
    board.clearContents();
    // SAFETY: a constant of AppKit's.
    board.setData_forType(Some(&NSData::with_bytes(png)), unsafe {
        NSPasteboardTypePNG
    })
}

/// Takes the logins and what else sites keep, or what is kept to load them faster.
pub fn clear(name: &str, logins: bool, done: oneshot::Sender<()>) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let agent = name.split('/').next().unwrap_or(name);
    let done = Cell::new(Some(done));
    let done = RcBlock::new(move || {
        if let Some(done) = done.take() {
            let _ = done.send(());
        }
    });
    // SAFETY: on the main thread; the names are WebKit's, which copies the block and calls it there.
    unsafe {
        let kinds = if logins {
            NSSet::from_slice(&[
                WKWebsiteDataTypeCookies,
                WKWebsiteDataTypeSessionStorage,
                WKWebsiteDataTypeLocalStorage,
                WKWebsiteDataTypeIndexedDBDatabases,
                WKWebsiteDataTypeServiceWorkerRegistrations,
            ])
        } else {
            NSSet::from_slice(&[
                WKWebsiteDataTypeDiskCache,
                WKWebsiteDataTypeMemoryCache,
                WKWebsiteDataTypeFetchCache,
            ])
        };
        store(mtm, agent).removeDataOfTypes_modifiedSince_completionHandler(
            &kinds,
            &NSDate::distantPast(),
            &done,
        );
    }
}

/// Puts cookies among the agent's. How many it took, and how many it would not.
pub fn set_cookies(name: &str, cookies: &[Cookie], done: oneshot::Sender<(usize, usize)>) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let agent = name.split('/').next().unwrap_or(name);
    let made: Vec<_> = cookies.iter().filter_map(cookie).collect();
    let (taken, refused) = (made.len(), cookies.len() - made.len());
    let left = Cell::new(taken);
    let done = Cell::new(Some(done));
    let each = RcBlock::new(move || {
        left.set(left.get().saturating_sub(1));
        if left.get() == 0
            && let Some(done) = done.take()
        {
            let _ = done.send((taken, refused));
        }
    });
    if made.is_empty() {
        each.call(());
        return;
    }
    // SAFETY: on the main thread; WebKit copies the block and calls it there once for each.
    unsafe {
        let jar = store(mtm, agent).httpCookieStore();
        for cookie in &made {
            jar.setCookie_completionHandler(cookie, Some(&each));
        }
    }
}

fn cookie(cookie: &Cookie) -> Option<Retained<NSHTTPCookie>> {
    // Foundation makes one of no host, which goes nowhere.
    if cookie.host.is_empty() {
        return None;
    }
    let text = |text: &str| -> Retained<AnyObject> { NSString::from_str(text).into() };
    let how = NSMutableDictionary::<NSString, AnyObject>::new();
    // SAFETY: the keys are Foundation's and each value is of the type its key asks for.
    unsafe {
        how.insert(NSHTTPCookieName, &*text(&cookie.name));
        how.insert(NSHTTPCookieValue, &*text(&cookie.value));
        how.insert(NSHTTPCookieDomain, &*text(&cookie.host));
        let path = if cookie.path.is_empty() {
            "/"
        } else {
            &cookie.path
        };
        how.insert(NSHTTPCookiePath, &*text(path));
        if cookie.secure {
            how.insert(NSHTTPCookieSecure, &*text("TRUE"));
        }
        if cookie.http_only {
            how.insert(&*NSString::from_str("HttpOnly"), &*text("TRUE"));
        }
        if let Some(at) = cookie.expires {
            let at: Retained<AnyObject> = NSDate::dateWithTimeIntervalSince1970(at).into();
            how.insert(NSHTTPCookieExpires, &*at);
        }
        let same_site = match cookie.same_site {
            Some("strict") => Some(NSHTTPCookieSameSiteStrict),
            Some(_) => Some(NSHTTPCookieSameSiteLax),
            None => None,
        };
        if let Some(same_site) = same_site {
            how.insert(NSHTTPCookieSameSitePolicy, &*text(&same_site.to_string()));
        }
        NSHTTPCookie::cookieWithProperties(&how)
    }
}

/// The keys of the app's, pressed while a page has them.
pub fn on_keys(pressed: impl Fn(&str, bool, bool) -> bool + 'static) {
    let seen = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: the event is AppKit's, alive for this call.
        let key = unsafe { event.as_ref() };
        let flags = key.modifierFlags();
        let ours = flags.contains(NSEventModifierFlags::Command)
            && !flags.intersects(NSEventModifierFlags::Control | NSEventModifierFlags::Option);
        let taken = ours
            && key.charactersIgnoringModifiers().is_some_and(|letter| {
                let shift = flags.contains(NSEventModifierFlags::Shift);
                pressed(&letter.to_string().to_lowercase(), shift, in_a_page(key))
            });
        if taken {
            std::ptr::null_mut()
        } else {
            event.as_ptr()
        }
    });
    // SAFETY: the block gives back the event it was given, or none.
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &seen)
    };
    // For as long as the app runs.
    std::mem::forget(monitor);
}

/// Whether what has the keys of the event's window is one of the pages.
fn in_a_page(event: &NSEvent) -> bool {
    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let has = event
        .window(mtm)
        .and_then(|window| window.firstResponder())
        .and_then(|has| has.downcast::<NSView>().ok());
    has.is_some_and(|has| tabs::is_page(&has))
}

/// Every page is closed, on the thread they live on.
pub fn end() {
    downloads::end();
    tabs::end();
    for page in PAGES.take().into_values() {
        page.delegate.ivars().loaded(Err(BrowserError::Closed));
    }
}

#[cfg(test)]
mod tests {
    use super::{store_id, strict};

    #[test]
    fn an_agents_logins_are_kept_by_its_id_and_by_nothing_that_is_not_one() {
        let id = store_id("agt_ad3fcc1404831b9e671e0c9a4b4d327c").unwrap();
        assert_eq!(id, "ad3fcc14-0483-1b9e-671e-0c9a4b4d327c");
        for not in [
            "",
            "agent",
            "agt_ad3f",
            "agt_zd3fcc1404831b9e671e0c9a4b4d327c",
        ] {
            assert_eq!(store_id(not), None);
        }
    }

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
