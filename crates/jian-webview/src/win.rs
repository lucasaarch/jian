//! The pages on Windows: a `WebView2` each, in a window that is off the screen.
//!
//! The window is shown while the page is read, as a page that is not has its timers slowed and draws
//! nothing. It is in no task bar and never takes the focus. Each page has a private profile of its
//! own, which is what isolates it; what little of it is on disk is in a folder that is emptied
//! before the first page of the next start.
//!
//! It is asked for things as Chromium is, over the `DevTools` protocol, which `WebView2` speaks to
//! the app alone: what reads a page runs in a world its scripts are not in.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicIsize, Ordering};

use base64::Engine as _;
use jian_browser::act::Input;
use jian_browser::{BrowserError, VIEWPORT};
use serde_json::{Value, json};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PERMISSION_STATE_DENY, COREWEBVIEW2_PROCESS_FAILED_KIND,
    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED, COREWEBVIEW2_WEB_ERROR_STATUS,
    COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
    COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED, CreateCoreWebView2EnvironmentWithOptions,
    ICoreWebView2, ICoreWebView2_4, ICoreWebView2_7, ICoreWebView2_8, ICoreWebView2_10,
    ICoreWebView2_18, ICoreWebView2Controller, ICoreWebView2Environment, ICoreWebView2Environment6,
    ICoreWebView2Environment10, ICoreWebView2EnvironmentOptions,
    ICoreWebView2NavigationCompletedEventArgs, ICoreWebView2NavigationCompletedEventArgs2,
};
use webview2_com::{
    BasicAuthenticationRequestedEventHandler, CallDevToolsProtocolMethodCompletedHandler,
    CoreWebView2EnvironmentOptions, CreateCoreWebView2ControllerCompletedHandler,
    CreateCoreWebView2EnvironmentCompletedHandler, DownloadStartingEventHandler,
    LaunchingExternalUriSchemeEventHandler, NavigationCompletedEventHandler,
    NavigationStartingEventHandler, NewWindowRequestedEventHandler,
    PermissionRequestedEventHandler, PrintToPdfCompletedHandler, ProcessFailedEventHandler,
    take_pwstr,
};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, HWND_MESSAGE, PostMessageW, RegisterClassW,
    SW_HIDE, SW_SHOWNOACTIVATE, ShowWindow, WM_APP, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    WS_POPUP,
};
use windows::core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR, Result, w};

use crate::session::{A_FILE, ONLY_WEB, Reply, may_open};

const CLASS: PCWSTR = w!("JianPage");
const WIDE: i32 = VIEWPORT.0 as i32;
const TALL: i32 = VIEWPORT.1 as i32;
/// Past every screen there is.
const NOWHERE: i32 = -32_000;
/// A window that is off the screen is drawn as one that is on it.
const ARGUMENTS: &str = "--disable-features=CalculateNativeWinOcclusion \
                         --disable-backgrounding-occluded-windows";
/// How often a page that moves while it is read is asked again.
const TRIES: u32 = 4;

/// The window the thread of the windows takes its work from; none before [`start`].
static INBOX: AtomicIsize = AtomicIsize::new(0);
static FOLDER: OnceLock<PathBuf> = OnceLock::new();

thread_local! {
    /// Only the thread of the windows has anything in these.
    static PAGES: RefCell<HashMap<u64, Rc<Page>>> = RefCell::default();
    static ENGINE: RefCell<Started> = const { RefCell::new(Started::No) };
}

/// The one browser process behind every page.
enum Started {
    No,
    /// And the pages that wait for it.
    Soon(Vec<(u64, Reply<()>)>),
    Yes(ICoreWebView2Environment),
}

struct Page {
    controller: ICoreWebView2Controller,
    web: ICoreWebView2,
    window: HWND,
    waiting: Rc<Waiting>,
    /// How many are reading it.
    awake: Cell<u32>,
}

/// Dropped by what takes it out of [`PAGES`], which is a turn of the thread of its own: nothing
/// that the page itself calls holds it past its call.
impl Drop for Page {
    fn drop(&mut self) {
        // SAFETY: a page is dropped on the thread it was made on, and nothing else has the window.
        unsafe {
            let _ = self.controller.Close();
            let _ = DestroyWindow(self.window);
        }
    }
}

/// What a page is waited for, and by whom.
#[derive(Default)]
struct Waiting {
    load: Cell<Option<Reply<()>>>,
    /// Why the load was refused here, which comes back as one that was cancelled.
    refused: Cell<Option<&'static str>>,
}

impl Waiting {
    fn loaded(&self, result: std::result::Result<(), BrowserError>) {
        self.refused.set(None);
        if let Some(reply) = self.load.take() {
            let _ = reply.send(result);
        }
    }

    fn completed(&self, args: &ICoreWebView2NavigationCompletedEventArgs) -> Result<()> {
        let (mut fine, mut status, mut http) =
            (BOOL::default(), COREWEBVIEW2_WEB_ERROR_STATUS::default(), 0);
        // SAFETY: each is written to by a call that is over when it returns.
        unsafe {
            args.IsSuccess(&raw mut fine)?;
            args.WebErrorStatus(&raw mut status)?;
            if let Ok(args) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                args.HttpStatusCode(&raw mut http)?;
            }
        }
        // A site that answers that it has no such page has answered, and with a page.
        if fine.as_bool() || http >= 400 {
            self.loaded(Ok(()));
        } else if let Some(why) = self.refused.take() {
            self.loaded(Err(BrowserError::Blocked(why.to_owned())));
        } else if status != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED
            && status != COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED
        {
            self.loaded(Err(BrowserError::Network(format!(
                "the site did not answer ({})",
                status.0
            ))));
        }
        // Cancelled, and not here: the page moved on, and what it moved to follows.
        Ok(())
    }
}

fn unsupported(why: &str) -> BrowserError {
    BrowserError::Unsupported(why.to_owned())
}

fn failed(error: &windows::core::Error) -> BrowserError {
    BrowserError::Launch(error.message())
}

/// Makes the thread that calls it the one the pages live on, the first time. `folder` is where
/// `WebView2` keeps what it must, and nothing else may be in it.
pub fn start(folder: &Path) {
    if FOLDER.set(folder.to_owned()).is_err() {
        return;
    }
    // SAFETY: the class and its name outlive the process's windows, and `receive` is a window
    // procedure.
    let inbox = unsafe {
        let Ok(module) = GetModuleHandleW(None) else {
            return;
        };
        let class = WNDCLASSW {
            lpfnWndProc: Some(receive),
            hInstance: module.into(),
            lpszClassName: CLASS,
            ..WNDCLASSW::default()
        };
        RegisterClassW(&raw const class);
        CreateWindowExW(
            windows::Win32::UI::WindowsAndMessaging::WINDOW_EX_STYLE(0),
            CLASS,
            PCWSTR::null(),
            windows::Win32::UI::WindowsAndMessaging::WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            Some(module.into()),
            None,
        )
    };
    match inbox {
        Ok(inbox) => INBOX.store(inbox.0 as isize, Ordering::Release),
        Err(error) => tracing::warn!(%error, "the pages have no window to be told what to do by"),
    }
}

type Work = Box<dyn FnOnce() + Send>;

extern "system" fn receive(window: HWND, message: u32, first: WPARAM, second: LPARAM) -> LRESULT {
    if message == WM_APP && window.0 as isize == INBOX.load(Ordering::Acquire) {
        // SAFETY: the window takes this message from `on_main` alone, which gives each one a box
        // of its own.
        let work = unsafe { Box::from_raw(second.0 as *mut Work) };
        work();
        return LRESULT(0);
    }
    // SAFETY: the arguments are those this was called with.
    unsafe { DefWindowProcW(window, message, first, second) }
}

/// Dropped when that thread has no window for it, and with it the reply it would have sent.
pub fn on_main(work: impl FnOnce() + Send + 'static) {
    let inbox = INBOX.load(Ordering::Acquire);
    if inbox == 0 {
        return;
    }
    let work: Work = Box::new(work);
    let work = Box::into_raw(Box::new(work));
    // SAFETY: a window's handle may be used on any thread, and the box is the receiver's from here.
    let sent = unsafe {
        PostMessageW(
            Some(HWND(inbox as *mut _)),
            WM_APP,
            WPARAM(0),
            LPARAM(work as isize),
        )
    };
    if sent.is_err() {
        // SAFETY: it was not sent, so it is still this one's.
        drop(unsafe { Box::from_raw(work) });
    }
}

fn find(id: u64) -> Option<Rc<Page>> {
    PAGES.with_borrow(|pages| pages.get(&id).cloned())
}

pub fn open(id: u64, _name: Option<String>, reply: Reply<()>) {
    let engine = ENGINE.with_borrow(|engine| match engine {
        Started::Yes(ready) => Some(ready.clone()),
        Started::Soon(_) | Started::No => None,
    });
    if let Some(engine) = engine {
        return make(&engine, id, reply);
    }
    let first = ENGINE.with_borrow_mut(|engine| {
        if let Started::Soon(pages) = engine {
            pages.push((id, reply));
            return false;
        }
        *engine = Started::Soon(vec![(id, reply)]);
        true
    });
    if first {
        launch();
    }
}

fn launch() {
    let folder = FOLDER.get().cloned().unwrap_or_default();
    // What an earlier run left there. In use by another, it stays.
    let _ = std::fs::remove_dir_all(&folder);
    let done = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(|result, made| {
        launched(&result.and_then(|()| made.ok_or_else(windows::core::Error::empty)));
        Ok(())
    }));
    let options = CoreWebView2EnvironmentOptions::default();
    // SAFETY: on the thread of the windows, and what is given outlives the call.
    let asked = unsafe {
        options.set_additional_browser_arguments(ARGUMENTS.to_owned());
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            &HSTRING::from(folder.as_path()),
            &ICoreWebView2EnvironmentOptions::from(options),
            &done,
        )
    };
    if let Err(error) = asked {
        launched(&Err(error));
    }
}

fn launched(result: &Result<ICoreWebView2Environment>) {
    let next = match result {
        Ok(engine) => Started::Yes(engine.clone()),
        Err(_) => Started::No,
    };
    let Started::Soon(pages) = ENGINE.replace(next) else {
        return;
    };
    for (id, reply) in pages {
        match result {
            Ok(engine) => make(engine, id, reply),
            Err(error) => drop(reply.send(Err(failed(error)))),
        }
    }
}

fn window() -> Result<HWND> {
    // SAFETY: the class was registered by `start`, without which nothing is asked of this thread.
    unsafe {
        CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            CLASS,
            PCWSTR::null(),
            WS_POPUP,
            NOWHERE,
            NOWHERE,
            WIDE,
            TALL,
            None,
            None,
            Some(GetModuleHandleW(None)?.into()),
            None,
        )
    }
}

fn make(engine: &ICoreWebView2Environment, id: u64, reply: Reply<()>) {
    let window = match window() {
        Ok(window) => window,
        Err(error) => return drop(reply.send(Err(failed(&error)))),
    };
    let reply = Rc::new(Cell::new(Some(reply)));
    let refuse = {
        let reply = Rc::clone(&reply);
        move |error: &windows::core::Error| {
            // SAFETY: the window has no page, and is this one's.
            let _ = unsafe { DestroyWindow(window) };
            if let Some(reply) = reply.take() {
                let _ = reply.send(Err(failed(error)));
            }
        }
    };
    let done = CreateCoreWebView2ControllerCompletedHandler::create(Box::new({
        let refuse = refuse.clone();
        move |result, made| {
            let made = result
                .and_then(|()| made.ok_or_else(windows::core::Error::empty))
                .and_then(|controller| page(controller, window));
            match made {
                Ok(page) => opened(id, page, reply.take()),
                Err(error) => refuse(&error),
            }
            Ok(())
        }
    }));
    // SAFETY: on the thread of the windows. The profile is of this page alone: what is private of
    // two pages of one profile is the same.
    let asked = unsafe {
        engine
            .cast::<ICoreWebView2Environment10>()
            .and_then(|engine| {
                let how = engine.CreateCoreWebView2ControllerOptions()?;
                let name = format!("page-{}-{id}", std::process::id());
                how.SetProfileName(&HSTRING::from(name))?;
                how.SetIsInPrivateModeEnabled(true)?;
                engine.CreateCoreWebView2ControllerWithOptions(window, &how, &done)
            })
    };
    if let Err(error) = asked {
        refuse(&error);
    }
}

fn page(controller: ICoreWebView2Controller, window: HWND) -> Result<Page> {
    let waiting = Rc::new(Waiting::default());
    // SAFETY: on the thread of the windows; the handlers are the page's for as long as it is.
    let web = unsafe {
        let web = controller.CoreWebView2()?;
        let likes = web.Settings()?;
        likes.SetAreDefaultScriptDialogsEnabled(false)?;
        likes.SetAreHostObjectsAllowed(false)?;
        likes.SetIsWebMessageEnabled(false)?;
        likes.SetIsStatusBarEnabled(false)?;
        listen(&web, &waiting)?;
        controller.SetBounds(RECT {
            left: 0,
            top: 0,
            right: WIDE,
            bottom: TALL,
        })?;
        controller.SetIsVisible(false)?;
        web
    };
    Ok(Page {
        controller,
        web,
        window,
        waiting,
        awake: Cell::new(0),
    })
}

/// # Safety
/// On the thread `web` was made on.
unsafe fn listen(web: &ICoreWebView2, waiting: &Rc<Waiting>) -> Result<()> {
    let mut token = 0;
    let token = &raw mut token;
    // SAFETY: the caller's. `token` is written to before each call returns, and an event's
    // arguments are alive for the handler's call.
    unsafe {
        let on = Rc::clone(waiting);
        web.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut url = PWSTR::null();
                args.Uri(&raw mut url)?;
                if !may_open(&take_pwstr(url)) {
                    on.refused.set(Some(ONLY_WEB));
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            token,
        )?;
        let on = Rc::clone(waiting);
        web.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                args.map_or(Ok(()), |args| on.completed(&args))
            })),
            token,
        )?;
        let on = Rc::clone(waiting);
        web.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&raw mut kind)?;
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                    // The next page starts another.
                    ENGINE.replace(Started::No);
                    on.loaded(Err(BrowserError::Closed));
                } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    on.loaded(Err(BrowserError::Closed));
                }
                Ok(())
            })),
            token,
        )?;
        let on = Rc::clone(waiting);
        web.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetCancel(true)?;
                args.SetHandled(true)?;
                on.loaded(Err(BrowserError::Blocked(A_FILE.to_owned())));
                Ok(())
            })),
            token,
        )?;
        // Nobody is there to be asked, and what `WebView2` would do by itself is ask.
        web.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                args.map_or(Ok(()), |args| args.SetHandled(true))
            })),
            token,
        )?;
        web.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                args.map_or(Ok(()), |args| {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)
                })
            })),
            token,
        )?;
        web.cast::<ICoreWebView2_8>()?.SetIsMuted(true)?;
        web.cast::<ICoreWebView2_10>()?
            .add_BasicAuthenticationRequested(
                &BasicAuthenticationRequestedEventHandler::create(Box::new(|_, args| {
                    args.map_or(Ok(()), |args| args.SetCancel(true))
                })),
                token,
            )?;
        web.cast::<ICoreWebView2_18>()?
            .add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    args.map_or(Ok(()), |args| args.SetCancel(true))
                })),
                token,
            )?;
    }
    Ok(())
}

/// The page is there once it has the size of one, whatever the screen's scale.
fn opened(id: u64, page: Page, reply: Option<Reply<()>>) {
    let Some(reply) = reply else { return };
    let page = Rc::new(page);
    PAGES.with_borrow_mut(|pages| pages.insert(id, Rc::clone(&page)));
    let size = json!({
        "width": VIEWPORT.0, "height": VIEWPORT.1, "deviceScaleFactor": 1, "mobile": false
    });
    call(
        &page.web,
        "Emulation.setDeviceMetricsOverride",
        &size,
        move |made| {
            // Nobody waits for it any more. Closed on a turn of its own and not here, which is the
            // page's: `WebView2` does not bear being closed by what it is calling.
            if reply.send(made.map(|_| ())).is_err() {
                on_main(move || close(id));
            }
        },
    );
}

/// `method` of the `DevTools` protocol, and what it answers.
fn call(
    web: &ICoreWebView2,
    method: &str,
    params: &Value,
    done: impl FnOnce(std::result::Result<Value, BrowserError>) + 'static,
) {
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
        move |result: Result<()>, said: String| {
            done(match result {
                Ok(()) => serde_json::from_str(&said).map_err(|e| unsupported(&e.to_string())),
                Err(error) => Err(unsupported(&format!("{} {said}", error.message()))),
            });
            Ok(())
        },
    ));
    // SAFETY: on the thread of the windows. Not asked, the handler is dropped and answers nothing,
    // which its caller takes for a page that is gone.
    let _ = unsafe {
        web.CallDevToolsProtocolMethod(
            &HSTRING::from(method),
            &HSTRING::from(params.to_string()),
            &handler,
        )
    };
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
    let (seen, how) = match (before, now) {
        (0, 1..) => (true, SW_SHOWNOACTIVATE),
        (1.., 0) => (false, SW_HIDE),
        _ => return,
    };
    // SAFETY: on the thread of the windows, and both are the page's.
    unsafe {
        let _ = ShowWindow(page.window, how);
        let _ = page.controller.SetIsVisible(seen);
    }
}

pub fn load(id: u64, url: &str, reply: Reply<()>) {
    let Some(page) = find(id) else { return };
    page.waiting.refused.set(None);
    page.waiting.load.set(Some(reply));
    // SAFETY: on the thread of the windows.
    if unsafe { page.web.Navigate(&HSTRING::from(url)) }.is_err() {
        let why = "that is not an address".to_owned();
        page.waiting.loaded(Err(BrowserError::Blocked(why)));
    }
}

pub fn stop_loading(id: u64) {
    if let Some(page) = find(id) {
        page.waiting.load.set(None);
        // SAFETY: on the thread of the windows.
        let _ = unsafe { page.web.Stop() };
    }
}

/// In a world of its own: the page can neither see the script nor change what it calls.
pub fn evaluate(id: u64, script: &str, reply: Reply<String>) {
    attempt(id, script.to_owned(), reply, TRIES);
}

/// The world is of the document that is there: one that comes in the middle takes it away, and the
/// new one is asked.
///
/// The page is looked for at every step. As it closes it answers what it still had to with an error,
/// from inside that call, and is no longer there to be asked again: it must not be.
fn attempt(id: u64, script: String, reply: Reply<String>, left: u32) {
    let Some(page) = find(id) else { return };
    call(&page.web, "Page.getFrameTree", &json!({}), move |tree| {
        let Some(page) = find(id) else { return };
        let tree = match tree {
            Ok(tree) => tree,
            Err(error) => return drop(reply.send(Err(error))),
        };
        let world = json!({ "frameId": tree["frameTree"]["frame"]["id"], "worldName": "jian" });
        call(
            &page.web,
            "Page.createIsolatedWorld",
            &world,
            move |world| {
                let Some(page) = find(id) else { return };
                let world = match world {
                    Ok(world) => world["executionContextId"].clone(),
                    Err(_) if left > 1 => return attempt(id, script, reply, left - 1),
                    Err(error) => return drop(reply.send(Err(error))),
                };
                let params =
                    json!({ "expression": script, "contextId": world, "returnByValue": true });
                call(&page.web, "Runtime.evaluate", &params, move |said| {
                    let said = match said {
                        Ok(said) => said,
                        Err(_) if left > 1 => return attempt(id, script, reply, left - 1),
                        Err(error) => return drop(reply.send(Err(error))),
                    };
                    let _ = reply.send(match said.get("exceptionDetails") {
                        Some(details) => Err(unsupported(&format!(
                            "the page's script failed: {}",
                            details["text"].as_str().unwrap_or("an exception")
                        ))),
                        None => Ok(said["result"]["value"]
                            .as_str()
                            .unwrap_or("null")
                            .to_owned()),
                    });
                });
            },
        );
    });
}

/// A click or a key, as the browser makes them of the page alone.
#[allow(
    clippy::needless_pass_by_value,
    reason = "as the other systems take it"
)]
pub fn input(id: u64, input: Input, reply: Reply<bool>) {
    let mut steps = jian_browser::cdp_input(&input);
    steps.reverse();
    step(id, steps, reply);
}

/// One after another. The page is looked for at each: it may be gone by then.
fn step(id: u64, mut steps: Vec<(&'static str, Value)>, reply: Reply<bool>) {
    let Some(page) = find(id) else { return };
    let Some((method, params)) = steps.pop() else {
        let _ = reply.send(Ok(true));
        return;
    };
    call(&page.web, method, &params, move |done| match done {
        Ok(_) => step(id, steps, reply),
        Err(error) => drop(reply.send(Err(error))),
    });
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
    let how = json!({ "format": "png" });
    call(&page.web, "Page.captureScreenshot", &how, move |drawn| {
        let _ = reply.send(drawn.and_then(|drawn| {
            base64::engine::general_purpose::STANDARD
                .decode(drawn["data"].as_str().unwrap_or(""))
                .map_err(|_| unsupported("the page could not be drawn"))
        }));
    });
}

pub fn print(id: u64, to: &Path, reply: Reply<()>) {
    let Some(page) = find(id) else { return };
    let reply = Rc::new(Cell::new(Some(reply)));
    let said = Rc::clone(&reply);
    let done = PrintToPdfCompletedHandler::create(Box::new(move |result, fine| {
        if let Some(reply) = said.take() {
            let _ = reply.send(if result.is_ok() && fine {
                Ok(())
            } else {
                Err(unsupported("the page could not be printed"))
            });
        }
        Ok(())
    }));
    // SAFETY: on the thread of the windows, and what is given outlives the call.
    let asked = unsafe {
        let engine = ENGINE.with_borrow(|engine| match engine {
            Started::Yes(engine) => Some(engine.clone()),
            _ => None,
        });
        engine
            .ok_or_else(windows::core::Error::empty)
            .and_then(|engine| engine.cast::<ICoreWebView2Environment6>())
            .and_then(|engine| {
                let how = engine.CreatePrintSettings()?;
                how.SetShouldPrintBackgrounds(true)?;
                how.SetShouldPrintHeaderAndFooter(false)?;
                how.SetMarginTop(0.0)?;
                how.SetMarginBottom(0.0)?;
                how.SetMarginLeft(0.0)?;
                how.SetMarginRight(0.0)?;
                page.web
                    .cast::<ICoreWebView2_7>()?
                    .PrintToPdf(&HSTRING::from(to), &how, &done)
            })
    };
    if let Err(error) = asked
        && let Some(reply) = reply.take()
    {
        let _ = reply.send(Err(unsupported(&error.message())));
    }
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
