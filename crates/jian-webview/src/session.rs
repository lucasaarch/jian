//! A page as the gateway holds it: it's number, and what is asked of the thread it lives on.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_browser::act::Input;
use jian_browser::read::{self, Evaluates};
use jian_browser::{
    Browser, BrowserError, COMMAND_TIMEOUT_MS, NAVIGATION_TIMEOUT_MS, NetworkPolicy, Page, Session,
    Who,
};
use serde_json::Value;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

#[cfg(target_os = "linux")]
use crate::linux as system;
#[cfg(target_os = "macos")]
use crate::mac as system;
#[cfg(windows)]
use crate::win as system;

const LOAD: Duration = Duration::from_millis(NAVIGATION_TIMEOUT_MS);
const COMMAND: Duration = Duration::from_millis(COMMAND_TIMEOUT_MS);
/// What a page is moved to before one that differs from it in its fragment alone, which would be
/// a jump within the page and no load.
const BLANK: &str = "about:blank";

/// Where the thread of the windows leaves its answer. Dropped without one, the page is gone.
pub type Reply<T> = oneshot::Sender<Result<T, BrowserError>>;

/// What the platform's `load` says of a page that went past the gate on an address that is none.
pub const ONLY_WEB: &str = "only http and https addresses can be opened";
/// And of one that turned out to be something the web view does not draw.
pub const A_FILE: &str = "that address is a file to download and not a page";

/// Whether a page may move to `url` by itself.
pub fn may_open(url: &str) -> bool {
    url::Url::parse(url)
        .is_ok_and(|url| matches!(url.scheme(), "http" | "https" | "about" | "data" | "blob"))
}

/// The number of the next page. Of the process and not of a [`WebView`]: they share the thread
/// their pages live on, and two pages of one number would be one page.
static NEXT: AtomicU64 = AtomicU64::new(0);

pub struct WebView {
    stop: CancellationToken,
}

impl WebView {
    pub fn new(stop: CancellationToken) -> Self {
        Self { stop }
    }
}

impl Browser for WebView {
    fn engine(&self) -> &'static str {
        if cfg!(windows) { "webview2" } else { "webkit" }
    }

    fn open(&self) -> BoxFuture<'_, Result<Box<dyn Session>, BrowserError>> {
        self.make(None)
    }

    #[cfg(target_os = "macos")]
    fn open_named<'a>(
        &'a self,
        name: &'a str,
    ) -> BoxFuture<'a, Result<Box<dyn Session>, BrowserError>> {
        self.make(Some(name.to_owned()))
    }

    #[cfg(target_os = "macos")]
    fn front<'a>(
        &'a self,
        name: &'a str,
    ) -> BoxFuture<'a, Result<Option<Box<dyn Session>>, BrowserError>> {
        Box::pin(async move {
            let mut session = self.session();
            let (id, name) = (session.id, name.to_owned());
            let found = session
                .ask(COMMAND, stuck, move |reply| system::front(id, &name, reply))
                .await?;
            let Some(to_load) = found else {
                return Ok(None);
            };
            if !to_load.is_empty() {
                let awake = session.awake();
                session.load(&to_load).await?;
                session.awake = Some(awake);
            }
            Ok(Some(Box::new(session) as Box<dyn Session>))
        })
    }
}

impl WebView {
    fn session(&self) -> WebSession {
        WebSession {
            id: NEXT.fetch_add(1, Ordering::Relaxed),
            stop: self.stop.clone(),
            awake: None,
        }
    }

    fn make(&self, name: Option<String>) -> BoxFuture<'_, Result<Box<dyn Session>, BrowserError>> {
        Box::pin(async move {
            // Made before it is asked for: if nobody waits for the answer, its drop closes it.
            let session = self.session();
            let id = session.id;
            let late = || BrowserError::Launch("the app did not open a page in time".to_owned());
            session
                .ask(COMMAND, late, move |reply| system::open(id, name, reply))
                .await?;
            Ok(Box::new(session) as Box<dyn Session>)
        })
    }
}

struct WebSession {
    id: u64,
    stop: CancellationToken,
    /// From a page's load to the first thing asked of it: let go between the two, it would take a
    /// moment to draw itself again, and what reads it would find it still.
    awake: Option<Awake>,
}

impl WebSession {
    async fn ask<T: Send + 'static>(
        &self,
        within: Duration,
        late: impl FnOnce() -> BrowserError + Send,
        work: impl FnOnce(Reply<T>) + Send + 'static,
    ) -> Result<T, BrowserError> {
        let (reply, answer) = oneshot::channel();
        system::on_main(move || work(reply));
        tokio::select! {
            biased;
            () = self.stop.cancelled() => Err(BrowserError::Closed),
            answer = tokio::time::timeout(within, answer) => match answer {
                Ok(Ok(answer)) => answer,
                Ok(Err(_)) => Err(BrowserError::Closed),
                Err(_) => Err(late()),
            },
        }
    }

    async fn load(&self, url: &str) -> Result<(), BrowserError> {
        let (id, url) = (self.id, url.to_owned());
        let late = || {
            system::on_main(move || system::stop_loading(id));
            BrowserError::Network("the page took too long to load".to_owned())
        };
        self.ask(LOAD, late, move |reply| system::load(id, &url, reply))
            .await
    }

    /// The page runs as one that is seen while this is held, and as the system likes otherwise.
    fn awake(&mut self) -> Awake {
        if let Some(awake) = self.awake.take() {
            return awake;
        }
        let id = self.id;
        system::on_main(move || system::awake(id, true));
        Awake(id)
    }
}

struct Awake(u64);

impl Drop for Awake {
    fn drop(&mut self) {
        let id = self.0;
        system::on_main(move || system::awake(id, false));
    }
}

fn stuck() -> BrowserError {
    BrowserError::Unsupported("the page did not answer in time".to_owned())
}

impl Evaluates for WebSession {
    fn evaluate<'a>(&'a self, expression: &'a str) -> BoxFuture<'a, Result<Value, BrowserError>> {
        Box::pin(async move {
            let id = self.id;
            // As text: a number and a list do not come back the same from every system.
            let script = format!("JSON.stringify({expression}) || 'null'");
            let said = self
                .ask(COMMAND, stuck, move |reply| {
                    system::evaluate(id, &script, reply);
                })
                .await?;
            serde_json::from_str(&said).map_err(|e| BrowserError::Unsupported(e.to_string()))
        })
    }
}

impl Session for WebSession {
    fn navigate<'a>(&'a mut self, url: &'a str) -> BoxFuture<'a, Result<Page, BrowserError>> {
        Box::pin(async move {
            NetworkPolicy::AnyNetwork.check(url, false).await?;
            let awake = self.awake();
            if let Some((page, _)) = url.split_once('#') {
                // Asked, as the page may have moved, by itself or by the person.
                let now = read::page(self).await?.url;
                if now.split('#').next() == Some(page) {
                    self.load(BLANK).await?;
                }
            }
            self.load(url).await?;
            let page = read::page(self).await?;
            // Some versions of macOS end a load that was refused with no page as one that went well.
            if page.url == BLANK && url != BLANK {
                return Err(BrowserError::Network(
                    "nothing came of the address".to_owned(),
                ));
            }
            self.awake = Some(awake);
            Ok(page)
        })
    }

    fn page(&mut self) -> BoxFuture<'_, Result<Page, BrowserError>> {
        Box::pin(async move { read::page(self).await })
    }

    fn evaluates(&self) -> &dyn Evaluates {
        self
    }

    fn input(&mut self, input: Input) -> BoxFuture<'_, Result<bool, BrowserError>> {
        Box::pin(async move {
            // Until it rests: what comes of it has to be drawn, too.
            self.awake = Some(self.awake());
            let id = self.id;
            self.ask(COMMAND, stuck, move |reply| {
                system::input(id, input, reply);
            })
            .await
        })
    }

    fn dress(&mut self, who: &Who) {
        let (id, who) = (self.id, who.clone());
        system::on_main(move || system::dress(id, &who));
    }

    fn leave(&mut self) {
        let id = self.id;
        system::on_main(move || system::leave(id));
    }

    fn rest(&mut self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move {
            let id = self.id;
            let asked = self
                .ask(COMMAND, stuck, move |reply| system::rest(id, reply))
                .await;
            self.awake = None;
            asked.ok().flatten()
        })
    }

    fn follow(&mut self) -> BoxFuture<'_, Result<(), BrowserError>> {
        Box::pin(async move {
            let id = self.id;
            self.ask(COMMAND, stuck, move |reply| system::follow(id, reply))
                .await
        })
    }

    fn text(&mut self) -> BoxFuture<'_, Result<String, BrowserError>> {
        Box::pin(async move {
            let awake = self.awake();
            let text = read::text(self).await;
            drop(awake);
            text
        })
    }

    fn screenshot(&mut self) -> BoxFuture<'_, Result<Vec<u8>, BrowserError>> {
        Box::pin(async move {
            let awake = self.awake();
            let id = self.id;
            let png = self
                .ask(COMMAND, stuck, move |reply| system::screenshot(id, reply))
                .await;
            drop(awake);
            read::checked_png(png?)
        })
    }

    fn pdf(&mut self) -> BoxFuture<'_, Result<Vec<u8>, BrowserError>> {
        Box::pin(async move {
            let broken = |e: std::io::Error| BrowserError::Unsupported(e.to_string());
            // The systems print to a file and to nothing else.
            let folder = tempfile::tempdir().map_err(broken)?;
            let path = folder.path().join("page.pdf");
            let (id, to) = (self.id, path.clone());
            let awake = self.awake();
            let printed = self
                .ask(COMMAND, stuck, move |reply| system::print(id, &to, reply))
                .await;
            drop(awake);
            printed?;
            read::checked_pdf(tokio::fs::read(&path).await.map_err(broken)?)
        })
    }

    fn close(self: Box<Self>) -> BoxFuture<'static, ()> {
        // Its drop does it, and is not waited for: that thread may be waiting for the gateway.
        Box::pin(async move { drop(self) })
    }
}

impl Drop for WebSession {
    fn drop(&mut self) {
        let id = self.id;
        system::on_main(move || system::close(id));
    }
}
