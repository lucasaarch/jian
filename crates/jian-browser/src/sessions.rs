//! The pages the agents hold open between tool calls, one per key (a tenant, and an agent in a
//! conversation).
//!
//! A key's page is made on its first call and is its own context, so what one conversation logged
//! in to is never seen by another. A page nobody uses for [`Sessions::new`]'s `ttl` is closed,
//! which is also what lets the program stop when idle. The name is what an engine knows the page
//! by when a person sees it too ([`Browser::open_named`]).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use crate::act::{self, Act, Look};
use crate::{Browser, BrowserError, Page, Session, Who};

/// The most pages open at once, over every key. A page is memory in the program.
const MAX_OPEN: usize = 16;

/// A page that was read: where it ended up and its text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Read {
    /// The page.
    pub page: Page,
    /// What a person would read on it.
    pub text: String,
}

struct Held {
    /// `None` once closed.
    session: tokio::sync::Mutex<Option<Box<dyn Session>>>,
    used: Mutex<Instant>,
}

/// The page a run works in: the one it opened, or what the person had in front of them when it first
/// asked, however they go on in the meantime.
struct Working {
    run: String,
    front: bool,
}

/// More runs than this are forgotten together: one that is asks again what is in front.
const MAX_WORKING: usize = 512;

type Table = Arc<tokio::sync::Mutex<HashMap<String, Arc<Held>>>>;

/// The open pages of a [`Browser`].
pub struct Sessions {
    browser: Arc<dyn Browser>,
    ttl: Duration,
    table: Table,
    working: Mutex<HashMap<String, Working>>,
}

impl Sessions {
    /// Pages of `browser`, each closed after `ttl` unused.
    #[must_use]
    pub fn new(browser: Arc<dyn Browser>, ttl: Duration) -> Self {
        Self {
            browser,
            ttl,
            table: Table::default(),
            working: Mutex::default(),
        }
    }

    /// Opens `url` in `key`'s page (made now if it has none) and reads it. From here on `run` works
    /// in it.
    ///
    /// # Errors
    /// What the browser says: see [`BrowserError`].
    pub async fn read(
        &self,
        key: &str,
        name: &str,
        run: &str,
        url: &str,
    ) -> Result<Read, BrowserError> {
        let held = self.held(key, name).await?;
        self.works(key, run, false);
        let result = async {
            let mut guard = held.session.lock().await;
            let session = guard.as_mut().ok_or(BrowserError::Closed)?;
            let page = session.navigate(url).await?;
            let text = session.text().await?;
            Ok(Read { page, text })
        }
        .await;
        held.used_now();
        self.lost(&held, result).await
    }

    /// Reads the page `run` works in, without loading it again. `None` when nothing is open.
    ///
    /// # Errors
    /// What the browser says: see [`BrowserError`].
    pub async fn current(
        &self,
        key: &str,
        name: &str,
        run: &str,
    ) -> Result<Option<Read>, BrowserError> {
        let Some(held) = self.target(key, name, run).await? else {
            return Ok(None);
        };
        let result = async {
            let mut guard = held.session.lock().await;
            let session = guard.as_mut().ok_or(BrowserError::Closed)?;
            let page = session.page().await?;
            if is_nowhere(&page) {
                return Ok(None);
            }
            let text = session.text().await?;
            held.used_now();
            Ok(Some(Read { page, text }))
        }
        .await;
        self.lost(&held, result).await
    }

    /// What there is to press and to write in, on the page `run` works in. `None` when nothing is
    /// open.
    ///
    /// # Errors
    /// What the browser says: see [`BrowserError`].
    pub async fn look(
        &self,
        key: &str,
        name: &str,
        run: &str,
        find: &str,
    ) -> Result<Option<Look>, BrowserError> {
        let Some(held) = self.target(key, name, run).await? else {
            return Ok(None);
        };
        let result = async {
            let guard = held.session.lock().await;
            let session = guard.as_ref().ok_or(BrowserError::Closed)?;
            let seen = act::look(session.evaluates(), find).await?;
            held.used_now();
            Ok(Some(seen).filter(|seen| !is_nowhere(&seen.page)))
        }
        .await;
        self.lost(&held, result).await
    }

    /// Does something on the page `run` works in, and says what there is then. `None` when nothing
    /// is open.
    ///
    /// # Errors
    /// What the browser says: see [`BrowserError`].
    pub async fn act(
        &self,
        key: &str,
        name: &str,
        run: &str,
        what: &Act,
        who: &Who,
    ) -> Result<Option<Look>, BrowserError> {
        let Some(held) = self.target(key, name, run).await? else {
            return Ok(None);
        };
        let result = async {
            let mut guard = held.session.lock().await;
            let session = guard.as_mut().ok_or(BrowserError::Closed)?;
            if is_nowhere(&session.page().await?) {
                return Ok(None);
            }
            session.dress(who);
            let seen = act::act(&mut **session, what).await;
            held.used_now();
            seen.map(Some)
        }
        .await;
        self.lost(&held, result).await
    }

    /// A page the engine lost (it stopped, or the machine that held it went away) is forgotten,
    /// so the next call opens one again rather than failing on it until it idles out, which a
    /// page in use never does. Called once the page is no longer locked.
    async fn lost<T>(
        &self,
        held: &Arc<Held>,
        result: Result<T, BrowserError>,
    ) -> Result<T, BrowserError> {
        if matches!(result, Err(BrowserError::Closed)) {
            let mut table = self.table.lock().await;
            table.retain(|_, kept| !Arc::ptr_eq(kept, held));
        }
        result
    }

    fn works(&self, key: &str, run: &str, front: bool) {
        let mut working = self.working.lock().unwrap_or_else(PoisonError::into_inner);
        if working.len() >= MAX_WORKING {
            working.clear();
        }
        let run = run.to_owned();
        working.insert(key.to_owned(), Working { run, front });
    }

    /// The page `run` works in. The first that is asked of it, when it opened none, is what the
    /// person has in front of them, and after that what it had open before.
    async fn target(
        &self,
        key: &str,
        name: &str,
        run: &str,
    ) -> Result<Option<Arc<Held>>, BrowserError> {
        let front_key = front_key(key);
        let known = self
            .working
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(key)
            .and_then(|working| (working.run == run).then_some(working.front));
        let held = async |key: &str| self.table.lock().await.get(key).map(Arc::clone);
        match known {
            Some(false) => return Ok(held(key).await),
            Some(true) => {
                if let Some(held) = held(&front_key).await {
                    return Ok(Some(held));
                }
            }
            None => {}
        }
        let Some(front) = self.browser.front(name).await? else {
            self.works(key, run, false);
            return Ok(held(key).await);
        };
        let before = self.table.lock().await.remove(&front_key);
        if let Some(before) = before {
            close_held(before).await;
        }
        let mut table = self.table.lock().await;
        let held = self.keep(&mut table, &front_key, front);
        self.works(key, run, true);
        Ok(Some(held))
    }

    /// `run` is over: its agent's pointer leaves the page it worked in.
    pub async fn leave(&self, key: &str, run: &str) {
        let front = {
            let working = self.working.lock().unwrap_or_else(PoisonError::into_inner);
            match working.get(key) {
                Some(working) if working.run == run => working.front,
                _ => return,
            }
        };
        let key = if front {
            front_key(key)
        } else {
            key.to_owned()
        };
        let held = self.table.lock().await.get(&key).map(Arc::clone);
        if let Some(held) = held
            && let Some(session) = &mut *held.session.lock().await
        {
            session.leave();
        }
    }

    /// Closes `key`'s page. `false` when it had none.
    pub async fn close(&self, key: &str) -> bool {
        let mut table = self.table.lock().await;
        let taken = [table.remove(key), table.remove(&front_key(key))];
        drop(table);
        let mut any = false;
        for held in taken.into_iter().flatten() {
            close_held(held).await;
            any = true;
        }
        any
    }

    async fn held(&self, key: &str, name: &str) -> Result<Arc<Held>, BrowserError> {
        let mut table = self.table.lock().await;
        if let Some(held) = table.get(key) {
            return Ok(Arc::clone(held));
        }
        if table.len() >= MAX_OPEN {
            return Err(BrowserError::Launch(
                "too many pages are open; close one first".to_owned(),
            ));
        }
        let session = self.browser.open_named(name).await?;
        Ok(self.keep(&mut table, key, session))
    }

    fn keep(
        &self,
        table: &mut HashMap<String, Arc<Held>>,
        key: &str,
        session: Box<dyn Session>,
    ) -> Arc<Held> {
        let held = Arc::new(Held {
            session: tokio::sync::Mutex::new(Some(session)),
            used: Mutex::new(Instant::now()),
        });
        table.insert(key.to_owned(), Arc::clone(&held));
        tokio::spawn(reap(
            Arc::clone(&self.table),
            key.to_owned(),
            Arc::clone(&held),
            self.ttl,
        ));
        held
    }
}

impl Held {
    fn used_now(&self) {
        *self.used.lock().unwrap_or_else(PoisonError::into_inner) = Instant::now();
    }
}

/// Where what the person had in front of them is held, beside the page of its own.
fn front_key(key: &str) -> String {
    format!("{key}#front")
}

fn is_nowhere(page: &Page) -> bool {
    matches!(page.url.as_str(), "" | "about:blank")
}

async fn close_held(held: Arc<Held>) {
    // A call still using the page finishes first, and the page is closed after it.
    let session = held.session.lock().await.take();
    if let Some(session) = session {
        session.close().await;
    }
}

/// Closes the page when it has not been used for `ttl`, or ends when someone else closed it.
async fn reap(table: Table, key: String, held: Arc<Held>, ttl: Duration) {
    loop {
        tokio::time::sleep(ttl).await;
        let mut guard = table.lock().await;
        if !guard.get(&key).is_some_and(|h| Arc::ptr_eq(h, &held)) {
            return;
        }
        let idle = held
            .used
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .elapsed();
        if idle >= ttl {
            guard.remove(&key);
            drop(guard);
            close_held(held).await;
            return;
        }
    }
}
