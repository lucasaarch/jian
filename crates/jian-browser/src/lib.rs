//! The agent's browser: open a page in an isolated context, read it, draw it.
//!
//! The browser is a program beside the gateway that speaks the Chrome `DevTools` Protocol: Obscura
//! (a small Rust and V8 engine, the default) and Chromium (the fallback for a site that does not
//! run in Obscura). The gateway does not link V8: it starts the program when a run first needs a
//! page, talks to it over a WebSocket and stops it when it has been idle.
//!
//! What is here: the [`Browser`] and [`Session`] traits; [`CdpBrowser`], which implements both
//! engines over one small CDP client (`cdp`), because they differ only in how they are started
//! and how a private network is refused; [`WithFallback`], which retries on the second engine
//! when the first one cannot run a site; and [`discover`], which finds a binary.
//!
//! The desktop app has the system's own web view, with no program (`jian-webview`), which serves
//! the machine link rather than a gateway. It implements the same traits, and reads a page as
//! these engines do ([`read`]).
//!
//! What is not here: where the binary comes from or what a person may ask for (the binary that
//! wires the gateway reads the configuration and builds the [`EngineConfig`]), and the agent's
//! tools (`jian-runtime`). Nothing here reads the environment.
//!
//! One program serves the whole gateway. Every [`Browser::open`] makes its own browser context,
//! with its own cookies and storage, and a context is never handed to a second caller, so two
//! tenants never share a page.

pub mod act;
mod cdp;
mod discover;
mod engine;
mod error;
mod fallback;
mod gate;
mod process;
pub mod read;
mod render;
mod session;
mod sessions;

use futures_util::future::BoxFuture;

pub use discover::discover;
pub use engine::{CdpBrowser, Engine, EngineConfig};
pub use error::BrowserError;
pub use fallback::WithFallback;
pub use gate::NetworkPolicy;
pub use render::{Format, render};
pub use session::cdp_input;
pub use sessions::{Read, Sessions};

/// How long a page may take to load, in milliseconds. A site that has not fired its `load` event
/// by then is reported as a network failure, not as one that cannot run here: waiting longer
/// would not change on the second engine.
pub const NAVIGATION_TIMEOUT_MS: u64 = 30_000;

/// How long a single `DevTools` command may take, in milliseconds. Above the navigation timeout,
/// so a slow load is cut by that one and not by this.
pub const COMMAND_TIMEOUT_MS: u64 = 45_000;

/// How long the program may take to start and answer, in milliseconds. The first start after a
/// boot reads the program from a cold disk: up to 20 s for the two engines on the Linux runner,
/// where the next takes one. A program that exits is noticed at once and does not wait for this.
pub const LAUNCH_TIMEOUT_MS: u64 = 45_000;

/// How long the program stays up with no page open before it is stopped, in seconds. A fresh
/// start costs a second or two, and a Chromium that idles costs a few hundred megabytes.
pub const IDLE_SECONDS: u64 = 120;

/// The most characters of text a page gives back. The agent reads far less; this stops a huge
/// page from filling the gateway's memory.
pub const MAX_TEXT_CHARS: usize = 200_000;

/// The widest and tallest a screenshot is, in pixels. Larger images are refused by the models
/// that read them.
pub const MAX_SCREENSHOT_SIDE: u32 = 1600;

/// The window every page is drawn in, in CSS pixels: under [`MAX_SCREENSHOT_SIDE`].
pub const VIEWPORT: (u32, u32) = (1280, 800);

/// The largest PDF accepted, in bytes.
pub const MAX_PDF_BYTES: usize = 50 * 1024 * 1024;

/// A page after it loaded.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Page {
    /// Where it ended, after redirects.
    pub url: String,
    /// Its title, empty when it has none.
    pub title: String,
}

/// An engine that can open isolated pages.
pub trait Browser: Send + Sync {
    /// The engine's name, for logs and for what the agent is told.
    fn engine(&self) -> &'static str;

    /// A new page in a new browser context: its cookies, storage and cache are its own and are
    /// gone when it closes. Starts the program if it is not running.
    fn open(&self) -> BoxFuture<'_, Result<Box<dyn Session>, BrowserError>>;

    /// The page of that name, where the engine has one a person sees too, and a new one otherwise.
    fn open_named<'a>(
        &'a self,
        _name: &'a str,
    ) -> BoxFuture<'a, Result<Box<dyn Session>, BrowserError>> {
        self.open()
    }

    /// What the person has in front of them in the conversation of that name, where the engine
    /// shows them one and there is something there.
    fn front<'a>(
        &'a self,
        _name: &'a str,
    ) -> BoxFuture<'a, Result<Option<Box<dyn Session>>, BrowserError>> {
        Box::pin(async { Ok(None) })
    }
}

/// Who acts in a page, as its pointer says: a name, and a color as `#rrggbb`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Who {
    /// What it is called.
    pub name: String,
    /// The color it has.
    pub color: String,
}

/// One page in its own context.
pub trait Session: Send {
    /// Loads `url` (http, https or a `data:` document) and waits for it to finish loading.
    fn navigate<'a>(&'a mut self, url: &'a str) -> BoxFuture<'a, Result<Page, BrowserError>>;

    /// Where the page is now, which is not where it was sent when it or the person moved it.
    fn page(&mut self) -> BoxFuture<'_, Result<Page, BrowserError>>;

    /// The page as scripts of ours see it.
    fn evaluates(&self) -> &dyn read::Evaluates;

    /// A click or a key, made as a hand makes one. `false` where the engine has none to make, and
    /// nothing was done.
    fn input(&mut self, _input: act::Input) -> BoxFuture<'_, Result<bool, BrowserError>> {
        Box::pin(async { Ok(false) })
    }

    /// Whose pointer is shown over the page, where somebody sees it.
    fn dress(&mut self, _who: &Who) {}

    /// The agent is done here for now: its pointer leaves the page, which stays as it is.
    fn leave(&mut self) {}

    /// What was done is over: the page may rest. What there is to tell of what came of it besides
    /// the page, as that it asked something, or brings a file.
    fn rest(&mut self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async { None })
    }

    /// Goes on in the page this one opened since it was last asked, if it did.
    fn follow(&mut self) -> BoxFuture<'_, Result<(), BrowserError>> {
        Box::pin(async { Ok(()) })
    }

    /// The text a person would read on the page, at most [`MAX_TEXT_CHARS`] characters.
    fn text(&mut self) -> BoxFuture<'_, Result<String, BrowserError>>;

    /// The window as a PNG, no side over [`MAX_SCREENSHOT_SIDE`].
    fn screenshot(&mut self) -> BoxFuture<'_, Result<Vec<u8>, BrowserError>>;

    /// The page as a PDF.
    fn pdf(&mut self) -> BoxFuture<'_, Result<Vec<u8>, BrowserError>>;

    /// Closes the page and throws its context away.
    fn close(self: Box<Self>) -> BoxFuture<'static, ()>;
}
