//! The tabs of each conversation. A tab is an address, and a page only while somebody has it in
//! front of them or an agent works in it: the pages of a conversation nobody looks at are let go of,
//! and made again from their addresses.
//!
//! An agent has a tab of its own among them, so the person going to another does not move its work,
//! and it opening a page does not take away theirs. Logins are the agent's, in all its conversations.
//!
//! Nothing here holds [`BOOK`] while it calls `WebKit`, which calls back.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::{Rc, Weak};
use std::time::Duration;

use dispatch2::{DispatchQueue, DispatchTime};
use objc2::MainThreadMarker;
use objc2::rc::Retained;
use objc2_app_kit::{NSView, NSWindow};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use objc2_web_kit::WKWebViewConfiguration;
use serde::{Deserialize, Serialize};

use crate::mac::{self, Page};
use crate::panel::{Act, State, TabState};
use crate::places::{Offered, Place, Places};

/// How long the pages of a conversation that was put away are kept, for a quick way back.
const KEPT: Duration = Duration::from_mins(10);
/// What changes is written together with what changes just after it.
const WRITE_AFTER: Duration = Duration::from_millis(500);
/// The most conversations whose tabs are kept from one start of the app to the next.
const KEPT_CONVERSATIONS: usize = 100;
/// The most tabs of a conversation that were closed and can be opened again.
const KEPT_CLOSED: usize = 20;

#[derive(Default, Serialize, Deserialize)]
struct Tab {
    id: u64,
    url: String,
    title: String,
    #[serde(skip)]
    error: Option<String>,
    #[serde(skip)]
    page: Weak<Page>,
}

#[derive(Default, Serialize, Deserialize)]
struct Conversation {
    tabs: Vec<Tab>,
    active: Option<u64>,
    /// The one the agent works in.
    agent: Option<u64>,
    /// When it was last used, among the others.
    used: u64,
    /// What the person holds of it: the agent holds its own.
    #[serde(skip)]
    held: Vec<Rc<Page>>,
    /// The addresses and the names of those that were closed, the last one last.
    #[serde(skip)]
    closed: Vec<(String, String)>,
    /// Counts how often it was shown and put away, which what lets go of it looks at.
    #[serde(skip)]
    turns: u64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Book {
    conversations: HashMap<String, Conversation>,
    places: Places,
    next: u64,
    #[serde(skip)]
    file: Option<PathBuf>,
    #[serde(skip)]
    writing: bool,
    /// The conversation in front of the person, and where in which window.
    #[serde(skip)]
    shown: Option<(String, Retained<NSWindow>, NSRect)>,
}

thread_local! {
    /// Only the main thread's has anything in it.
    static BOOK: RefCell<Book> = RefCell::default();
}

impl Conversation {
    fn tab(&mut self, id: Option<u64>) -> Option<&mut Tab> {
        let id = id?;
        self.tabs.iter_mut().find(|tab| tab.id == id)
    }
}

/// The agent a conversation is with, whose logins and places are its own.
pub fn agent_of(name: &str) -> &str {
    name.split('/').next().unwrap_or(name)
}

fn change<T>(work: impl FnOnce(&mut Book) -> T) -> T {
    let (out, write) = BOOK.with_borrow_mut(|book| {
        let out = work(book);
        let write = book.file.is_some() && !book.writing;
        book.writing |= write;
        (out, write)
    });
    if write {
        let when = DispatchTime::try_from(WRITE_AFTER).unwrap_or(DispatchTime::NOW);
        let _ = DispatchQueue::main().after(when, save);
    }
    out
}

/// Where it is all kept from one start to the next.
pub fn start(file: &Path) {
    // Nothing there, or nothing that can be read, is a book with nothing in it.
    let mut book: Book = fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    book.file = Some(file.to_owned());
    BOOK.set(book);
}

fn save() {
    BOOK.with_borrow_mut(|book| {
        book.writing = false;
        let Some(file) = book.file.clone() else {
            return;
        };
        book.conversations.retain(|_, conversation| {
            !conversation.tabs.is_empty()
                || !conversation.held.is_empty()
                || !conversation.closed.is_empty()
        });
        while book.conversations.len() > KEPT_CONVERSATIONS {
            let oldest = book
                .conversations
                .iter()
                .min_by_key(|(_, conversation)| conversation.used)
                .map(|(name, _)| name.clone());
            let Some(oldest) = oldest else { break };
            book.conversations.remove(&oldest);
        }
        if let Err(error) = written(&file, book) {
            tracing::warn!(%error, "the browser's tabs could not be kept");
        }
    });
}

/// Replaced whole, so a crash leaves the last good one, and readable by this person alone.
fn written(file: &Path, book: &Book) -> std::io::Result<()> {
    use std::io::Write as _;
    use std::os::unix::fs::OpenOptionsExt as _;
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder)?;
    }
    let beside = file.with_extension("tmp");
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&beside)?;
    out.write_all(&serde_json::to_vec(book)?)?;
    drop(out);
    fs::rename(beside, file)
}

/// A new tab, which is the one in front when it is `front` or there is no other.
fn add(name: &str, url: &str, front: bool) -> u64 {
    change(|book| {
        book.next += 1;
        let id = book.next;
        let conversation = book.conversations.entry(name.to_owned()).or_default();
        conversation.used = id;
        conversation.tabs.push(Tab {
            id,
            url: url.to_owned(),
            ..Tab::default()
        });
        if front || conversation.active.is_none() {
            conversation.active = Some(id);
        }
        id
    })
}

fn is_shown(name: &str) -> bool {
    BOOK.with_borrow(|book| book.shown.as_ref().is_some_and(|(shown, ..)| shown == name))
}

fn active(name: &str) -> Option<u64> {
    BOOK.with_borrow(|book| book.conversations.get(name)?.active)
}

/// The tab's page when there is one now.
fn page(name: &str, id: u64) -> Option<Rc<Page>> {
    BOOK.with_borrow_mut(|book| {
        let tab = book.conversations.get_mut(name)?.tab(Some(id))?;
        tab.page.upgrade()
    })
}

fn put(name: &str, id: u64, page: &Rc<Page>) {
    BOOK.with_borrow_mut(|book| {
        let shown = book.shown.as_ref().is_some_and(|(shown, ..)| shown == name);
        let Some(conversation) = book.conversations.get_mut(name) else {
            return;
        };
        if let Some(tab) = conversation.tab(Some(id)) {
            tab.page = Rc::downgrade(page);
        }
        if shown {
            conversation.held.push(Rc::clone(page));
        }
    });
}

/// The tab's page, made if there is none. Whether it was, and with it the address it is not yet at.
fn live(mtm: MainThreadMarker, name: &str, id: u64) -> (Rc<Page>, Option<String>) {
    if let Some(page) = page(name, id) {
        return (page, None);
    }
    let made = Rc::new(mac::make(
        mtm,
        Some((name.to_owned(), id)),
        agent_of(name),
        None,
    ));
    put(name, id, &made);
    let url = BOOK.with_borrow_mut(|book| {
        let tab = book.conversations.get_mut(name)?.tab(Some(id))?;
        Some(tab.url.clone()).filter(|url| !url.is_empty())
    });
    (made, url)
}

/// As [`live`], and on its way to its address, which is not somewhere the person went now.
fn restored(mtm: MainThreadMarker, name: &str, id: u64) -> Rc<Page> {
    let (page, url) = live(mtm, name, id);
    if let Some(url) = url {
        page.go(&url, true);
    }
    page
}

/// Puts in front of the person the page of the tab that is, and no other.
fn settle() {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let shown = BOOK.with_borrow(|book| book.shown.clone());
    let front = shown.as_ref().and_then(|(name, window, frame)| {
        let id = active(name)?;
        let there = BOOK.with_borrow_mut(|book| {
            let tab = book.conversations.get_mut(name)?.tab(Some(id))?;
            // One that could not be opened has its reason in its place, and a new one the start.
            Some(tab.error.is_none() && (!tab.url.is_empty() || tab.page.strong_count() > 0))
        });
        (there == Some(true)).then(|| (restored(mtm, name, id), window.clone(), *frame))
    });
    let others: Vec<Rc<Page>> = BOOK.with_borrow(|book| {
        let tabs = book.conversations.values().flat_map(|one| &one.tabs);
        tabs.filter_map(|tab| tab.page.upgrade())
            .filter(|page| {
                front
                    .as_ref()
                    .is_none_or(|(front, ..)| !Rc::ptr_eq(front, page))
            })
            .collect()
    });
    for other in others {
        other.show(None);
    }
    if let Some((page, window, frame)) = front {
        page.show(Some((window, frame)));
    }
}

/// # Safety
/// `window` is an `NSWindow` that is alive.
pub unsafe fn show(name: &str, window: *mut c_void, at: [f64; 4]) {
    // SAFETY: the caller's.
    let Some(window) = (unsafe { Retained::retain(window.cast::<NSWindow>()) }) else {
        return;
    };
    if !is_shown(name) {
        hide();
    }
    let [left, top, wide, tall] = at;
    let content = window.contentView();
    let height = content
        .as_ref()
        .map_or(0.0, |view| view.bounds().size.height);
    let flipped = content.is_some_and(|view| view.isFlipped());
    let top = if flipped { top } else { height - top - tall };
    let frame = NSRect::new(NSPoint::new(left, top), NSSize::new(wide, tall));
    BOOK.with_borrow_mut(|book| {
        book.shown = Some((name.to_owned(), window, frame));
        if let Some(conversation) = book.conversations.get_mut(name) {
            conversation.turns += 1;
            conversation.held = conversation
                .tabs
                .iter()
                .filter_map(|tab| tab.page.upgrade())
                .collect();
        }
    });
    settle();
}

pub fn hide() {
    let Some((name, ..)) = BOOK.with_borrow_mut(|book| book.shown.take()) else {
        return;
    };
    settle();
    let turns = BOOK.with_borrow_mut(|book| {
        let conversation = book.conversations.get_mut(&name)?;
        conversation.turns += 1;
        Some(conversation.turns)
    });
    let Some(turns) = turns else { return };
    let later = DispatchTime::try_from(KEPT).unwrap_or(DispatchTime::FOREVER);
    let _ = DispatchQueue::main().after(later, move || {
        let gone = BOOK.with_borrow_mut(|book| {
            let conversation = book.conversations.get_mut(&name)?;
            (conversation.turns == turns).then(|| std::mem::take(&mut conversation.held))
        });
        drop(gone);
    });
}

pub fn state(name: &str) -> State {
    let mut out = State::default();
    let tabs: Vec<(u64, Option<Rc<Page>>)> = BOOK.with_borrow(|book| {
        let tabs = book.conversations.get(name).map(|one| &one.tabs[..]);
        let tabs = tabs.unwrap_or_default().iter();
        tabs.map(|tab| (tab.id, tab.page.upgrade())).collect()
    });
    let now = active(name);
    out.active = now;
    let agent = BOOK.with_borrow(|book| book.conversations.get(name)?.agent);
    for (id, page) in tabs {
        let live = page.as_ref().map(|page| page.now());
        // Where it got to without a load, and what it calls itself since.
        let mut moved = false;
        let (tab, error, favorite) = BOOK.with_borrow_mut(|book| {
            let agent = agent_of(name);
            let mut seen = (String::new(), String::new(), None);
            if let Some(tab) = book
                .conversations
                .get_mut(name)
                .and_then(|one| one.tab(Some(id)))
            {
                if let Some(now) = &live
                    && tab.error.is_none()
                    && !matches!(&*now.url, "" | "about:blank")
                {
                    moved = tab.url != now.url || (tab.title != now.title && !now.title.is_empty());
                    tab.url.clone_from(&now.url);
                    if !now.loading || !now.title.is_empty() {
                        tab.title.clone_from(&now.title);
                    }
                }
                seen = (tab.url.clone(), tab.title.clone(), tab.error.clone());
            }
            let (url, title, error) = seen;
            moved |= book.places.titled(agent, &url, &title);
            let favorite = !url.is_empty() && book.places.is_favorite(agent, &url);
            (
                TabState {
                    id,
                    url,
                    title,
                    loading: false,
                    agent: false,
                },
                error,
                favorite,
            )
        });
        if moved {
            change(|_| ());
        }
        let loading = live.as_ref().is_some_and(|live| live.loading);
        if now == Some(id) {
            out.favorite = favorite;
            out.error = error;
            out.back = live.as_ref().is_some_and(|live| live.back);
            out.forward = live.as_ref().is_some_and(|live| live.forward);
        }
        let agent = agent == Some(id);
        out.tabs.push(TabState {
            loading,
            agent,
            ..tab
        });
    }
    out
}

pub fn new_tab(name: &str) -> u64 {
    // One that is at nothing is as good as new.
    let blank = BOOK.with_borrow_mut(|book| {
        let conversation = book.conversations.get_mut(name)?;
        // The agent's is not: it is on its way to somewhere.
        let agent = conversation.agent;
        let blank = |tab: &&Tab| tab.url.is_empty() && Some(tab.id) != agent;
        let blank = conversation.tabs.iter().find(blank)?.id;
        conversation.active = Some(blank);
        Some(blank)
    });
    let id = blank.unwrap_or_else(|| add(name, "", true));
    settle();
    id
}

pub fn select(name: &str, id: u64) {
    change(|book| {
        if let Some(conversation) = book.conversations.get_mut(name)
            && conversation.tab(Some(id)).is_some()
        {
            conversation.active = Some(id);
        }
    });
    settle();
}

pub fn close(name: &str, id: u64) {
    let gone = change(|book| {
        let conversation = book.conversations.get_mut(name)?;
        let at = conversation.tabs.iter().position(|tab| tab.id == id)?;
        let gone = conversation.tabs.remove(at);
        let page = gone.page.upgrade();
        if !gone.url.is_empty() {
            conversation.closed.push((gone.url, gone.title));
            let over = conversation.closed.len().saturating_sub(KEPT_CLOSED);
            conversation.closed.drain(..over);
        }
        if conversation.active == Some(id) {
            // The one that comes after it, or the last there is.
            let next = conversation.tabs.get(at).or(conversation.tabs.last());
            conversation.active = next.map(|tab| tab.id);
        }
        if conversation.agent == Some(id) {
            conversation.agent = None;
        }
        conversation
            .held
            .retain(|held| page.as_ref().is_none_or(|page| !Rc::ptr_eq(held, page)));
        page
    });
    if let Some(page) = gone {
        page.show(None);
    }
    settle();
}

/// The tab that was closed last is opened again, in front. Whether there was one.
pub fn reopen(name: &str) -> bool {
    let last = BOOK.with_borrow_mut(|book| book.conversations.get_mut(name)?.closed.pop());
    let Some((url, title)) = last else {
        return false;
    };
    let id = add(name, &url, true);
    change(|book| {
        if let Some(tab) = book
            .conversations
            .get_mut(name)
            .and_then(|one| one.tab(Some(id)))
        {
            tab.title = title;
        }
    });
    settle();
    true
}

/// What a page was sent to was a file, and it stayed where it was. One that was nowhere goes: it was
/// opened for the file, or is as good as new.
pub fn stayed(name: &str, id: u64) {
    let Some(page) = page(name, id) else { return };
    if page.was_somewhere() {
        return;
    }
    let only = BOOK.with_borrow_mut(|book| {
        let conversation = book.conversations.get_mut(name)?;
        let tab = conversation.tab(Some(id))?;
        tab.url.clear();
        tab.title.clear();
        Some(conversation.tabs.len() == 1)
    });
    if only == Some(false) {
        close(name, id);
    } else {
        settle();
    }
}

/// The tab in front goes there, or a new one does when there is none.
pub fn go(name: &str, url: &str) -> bool {
    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let id = active(name).unwrap_or_else(|| add(name, "", true));
    let (page, _) = live(mtm, name, id);
    let before = change(|book| {
        let tab = book.conversations.get_mut(name)?.tab(Some(id))?;
        tab.error = None;
        // Before it is known where it ends, so the tab is no longer one that is at nothing.
        Some(std::mem::replace(&mut tab.url, url.to_owned()))
    });
    if !page.go(url, false) {
        change(|book| {
            if let Some(tab) = book
                .conversations
                .get_mut(name)
                .and_then(|one| one.tab(Some(id)))
            {
                tab.url = before.unwrap_or_default();
            }
        });
        return false;
    }
    // Nobody else has it, unless it is the one that is shown.
    if !is_shown(name) {
        keep(name, page);
    }
    settle();
    true
}

/// Kept as one that was just put away.
fn keep(name: &str, page: Rc<Page>) {
    let turns = BOOK.with_borrow_mut(|book| {
        let conversation = book.conversations.get_mut(name)?;
        conversation.held.push(page);
        conversation.turns += 1;
        Some(conversation.turns)
    });
    let (Some(turns), name) = (turns, name.to_owned()) else {
        return;
    };
    let later = DispatchTime::try_from(KEPT).unwrap_or(DispatchTime::FOREVER);
    let _ = DispatchQueue::main().after(later, move || {
        let gone = BOOK.with_borrow_mut(|book| {
            let conversation = book.conversations.get_mut(&name)?;
            (conversation.turns == turns).then(|| std::mem::take(&mut conversation.held))
        });
        drop(gone);
    });
}

pub fn act(name: &str, act: Act) {
    let Some(id) = active(name) else { return };
    let failed = change(|book| {
        let tab = book.conversations.get_mut(name)?.tab(Some(id))?;
        let failed = tab.error.take().is_some();
        Some((failed, tab.url.clone()))
    });
    // What could not be opened was never anywhere, so there is nothing of it to load again.
    if let (Some((true, url)), Act::Reload | Act::ReloadAll) = (&failed, act) {
        go(name, url);
        return;
    }
    if let Some(page) = page(name, id) {
        page.act(act);
    }
    settle();
}

/// The page in front of the person, for what is done with how it looks.
pub fn front(name: &str) -> Option<Rc<Page>> {
    page(name, active(name)?)
}

/// What the agent works in: its own tab, or one that is at nothing, or a new one. Not in front, so
/// that what the person has stays there, unless they have nothing.
pub fn for_agent(mtm: MainThreadMarker, name: &str) -> (Rc<Page>, Option<String>) {
    let known = BOOK.with_borrow_mut(|book| {
        let conversation = book.conversations.get_mut(name)?;
        let own = conversation.agent;
        let blank = |tab: &&Tab| tab.url.is_empty();
        let id = conversation
            .tab(own)
            .map(|tab| tab.id)
            .or_else(|| conversation.tabs.iter().find(blank).map(|tab| tab.id))?;
        conversation.agent = Some(id);
        Some(id)
    });
    let id = known.unwrap_or_else(|| {
        let id = add(name, "", false);
        change(|book| {
            if let Some(conversation) = book.conversations.get_mut(name) {
                conversation.agent = Some(id);
            }
        });
        id
    });
    live(mtm, name, id)
}

/// The page the person has in front of them, for the agent to read. And where it is yet to go.
pub fn for_reading(mtm: MainThreadMarker, name: &str) -> Option<(Rc<Page>, Option<String>)> {
    let id = active(name)?;
    let somewhere = BOOK.with_borrow_mut(|book| {
        let tab = book.conversations.get_mut(name)?.tab(Some(id))?;
        Some(!tab.url.is_empty() && tab.error.is_none())
    });
    (somewhere == Some(true)).then(|| live(mtm, name, id))
}

/// A page asked for another beside it, which `WebKit` opens with what it gives to make it. It is in
/// front when the one that asked is: what an agent does elsewhere takes nothing away from the person.
pub fn beside(
    mtm: MainThreadMarker,
    name: &str,
    from: u64,
    how: &WKWebViewConfiguration,
) -> Rc<Page> {
    let front = active(name) == Some(from);
    let id = add(name, "", front);
    let tab = Some((name.to_owned(), id));
    let page = Rc::new(mac::make(mtm, tab, agent_of(name), Some(how)));
    put(name, id, &page);
    if !is_shown(name) {
        keep(name, Rc::clone(&page));
    }
    // On a turn of its own: `WebKit` has yet to be given the view.
    DispatchQueue::main().exec_async(settle);
    page
}

/// What an agent works in went on in another tab.
pub fn moved(name: &str, from: u64, to: u64) {
    change(|book| {
        if let Some(conversation) = book.conversations.get_mut(name)
            && conversation.agent == Some(from)
        {
            conversation.agent = Some(to);
        }
    });
}

/// A link opened in a tab behind the one it is in.
pub fn behind(name: &str, url: &str) {
    add(name, url, false);
}

/// A page is where it was going. `quiet` when nobody went there: an agent did, or it was made again.
pub fn finished(name: &str, id: u64, url: &str, title: &str, quiet: bool) {
    if matches!(url, "" | "about:blank") {
        return;
    }
    change(|book| {
        if let Some(tab) = book
            .conversations
            .get_mut(name)
            .and_then(|one| one.tab(Some(id)))
        {
            url.clone_into(&mut tab.url);
            title.clone_into(&mut tab.title);
            tab.error = None;
        }
        if !quiet && url.starts_with("http") {
            book.places.visited(agent_of(name), url, title);
        }
    });
}

/// A page is going somewhere, whatever became of it before.
pub fn started(name: &str, id: u64) {
    let failed = BOOK.with_borrow_mut(|book| {
        let tab = book.conversations.get_mut(name)?.tab(Some(id))?;
        tab.error.take()
    });
    if failed.is_some() {
        settle();
    }
}

pub fn failed(name: &str, id: u64, why: &str) {
    BOOK.with_borrow_mut(|book| {
        if let Some(tab) = book
            .conversations
            .get_mut(name)
            .and_then(|one| one.tab(Some(id)))
        {
            tab.error = Some(why.to_owned());
        }
    });
    settle();
}

pub fn offered(name: &str) -> Offered {
    BOOK.with_borrow(|book| book.places.offered(agent_of(name)))
}

pub fn set_favorite(name: &str, url: &str, title: &str, on: bool) {
    let place = Place {
        url: url.to_owned(),
        title: title.to_owned(),
    };
    change(|book| book.places.set_favorite(agent_of(name), place, on));
}

pub fn forget(name: &str, url: &str) {
    change(|book| book.places.forget(agent_of(name), url));
}

pub fn clear_recents(name: &str) {
    change(|book| book.places.clear_recents(agent_of(name)));
}

/// The pages of all tabs that have one.
pub fn pages() -> Vec<Rc<Page>> {
    BOOK.with_borrow(|book| {
        let tabs = book.conversations.values().flat_map(|one| &one.tabs);
        tabs.filter_map(|tab| tab.page.upgrade()).collect()
    })
}

/// Whether a view is a page, or in one.
pub fn is_page(view: &NSView) -> bool {
    pages().iter().any(|page| view.isDescendantOf(&page.view()))
}

/// Every page is let go of, and what there is to keep is kept.
pub fn end() {
    let pages: Vec<Rc<Page>> = BOOK.with_borrow_mut(|book| {
        book.shown = None;
        let held = book.conversations.values_mut();
        held.flat_map(|one| std::mem::take(&mut one.held)).collect()
    });
    for page in &pages {
        page.show(None);
    }
    save();
}
