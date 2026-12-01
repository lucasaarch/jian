//! What a person brings from a page into their downloads.
//!
//! A file is kept by the name the site gives it, made safe, beside what is there and never over it.
//! It is marked as one that came from the web, so macOS asks before it is run, and nothing here opens
//! it but the person. A page that nobody has in front of them, and in which no agent was asked to do
//! something, brings nothing.

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::NSWorkspace;
use objc2_foundation::{
    NSArray, NSError, NSMutableDictionary, NSProgressReporting, NSString, NSURL,
    NSURLQuarantinePropertiesKey, NSURLResponse,
};
use objc2_web_kit::{WKDownload, WKDownloadDelegate};

use crate::panel::{Download, Fetched};

/// A page that brings one file after another brings no more than these at a time.
const MAX_GOING: usize = 8;
/// What is told of, with the last one first. Those that go on are always among them.
const KEPT: usize = 50;
const MAX_NAME_CHARS: usize = 120;

struct Entry {
    id: u64,
    agent: String,
    name: String,
    from: String,
    /// Where it is kept, once it has a name there.
    path: Option<PathBuf>,
    state: Fetched,
    /// While it goes on. It does not keep what it tells.
    going: Option<(Retained<WKDownload>, Retained<Downloader>)>,
}

#[derive(Default)]
struct List {
    entries: Vec<Entry>,
    folder: Option<PathBuf>,
    next: u64,
}

thread_local! {
    /// Only the main thread's has anything in it.
    static LIST: RefCell<List> = RefCell::default();
}

/// Who is told what it is called, once that is known.
type Tell = Box<dyn FnOnce(&str)>;

struct Of {
    id: u64,
    tell: RefCell<Option<Tell>>,
}

define_class!(
    // SAFETY: NSObject asks nothing of a subclass, and this one has no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "JianDownloader"]
    #[ivars = Of]
    struct Downloader;

    // SAFETY: NSObjectProtocol asks nothing.
    unsafe impl NSObjectProtocol for Downloader {}

    // SAFETY: the signatures are the protocol's.
    unsafe impl WKDownloadDelegate for Downloader {
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        fn decide(
            &self,
            _: &WKDownload,
            _: &NSURLResponse,
            suggested: &NSString,
            answer: &block2::DynBlock<dyn Fn(*mut NSURL)>,
        ) {
            let Some((path, name)) = placed(self.ivars().id, &suggested.to_string()) else {
                answer.call((std::ptr::null_mut(),));
                return;
            };
            let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
            answer.call((Retained::as_ptr(&url).cast_mut(),));
            if let Some(tell) = self.ivars().tell.take() {
                tell(&name);
            }
        }

        #[unsafe(method(downloadDidFinish:))]
        fn finished(&self, _: &WKDownload) {
            ended(self.ivars().id, None);
        }

        #[unsafe(method(download:didFailWithError:resumeData:))]
        fn failed(&self, _: &WKDownload, error: &NSError, _: Option<&objc2_foundation::NSData>) {
            ended(
                self.ivars().id,
                Some(error.localizedDescription().to_string()),
            );
        }
    }
);

impl Downloader {
    fn new(mtm: MainThreadMarker, of: Of) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(of);
        // SAFETY: NSObject's init, with the ivars set.
        unsafe { msg_send![super(this), init] }
    }
}

/// Where they are kept.
pub fn start(folder: &Path) {
    LIST.with_borrow_mut(|list| list.folder = Some(folder.to_owned()));
}

/// Whether one more may be brought.
pub fn room() -> bool {
    LIST.with_borrow(|list| {
        let going = list.entries.iter().filter(|entry| entry.going.is_some());
        list.folder.is_some() && going.count() < MAX_GOING
    })
}

/// A page brings something.
pub fn begin(
    mtm: MainThreadMarker,
    download: &WKDownload,
    agent: &str,
    from: &str,
    tell: Option<Tell>,
) {
    let id = LIST.with_borrow_mut(|list| {
        list.next += 1;
        list.next
    });
    let tells = Downloader::new(
        mtm,
        Of {
            id,
            tell: RefCell::new(tell),
        },
    );
    // SAFETY: on the main thread, and the one it tells is kept until it ends.
    unsafe { download.setDelegate(Some(ProtocolObject::from_ref(&*tells))) };
    LIST.with_borrow_mut(|list| {
        list.entries.insert(
            0,
            Entry {
                id,
                agent: agent.to_owned(),
                name: String::new(),
                from: from.to_owned(),
                path: None,
                state: Fetched::Going,
                going: Some((Retained::from(download), tells)),
            },
        );
        let mut at = 0;
        list.entries.retain(|entry| {
            at += 1;
            at <= KEPT || entry.going.is_some()
        });
    });
}

/// The name a site gives, as one a file may have and a person may trust: of no other folder, not
/// hidden, and read in the order it is written in.
fn safe_name(suggested: &str) -> String {
    let turns = |c: char| matches!(c, '\u{200e}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
    let kept: String = suggested
        .chars()
        .filter(|c| !c.is_control() && !turns(*c))
        .map(|c| {
            if matches!(c, '/' | '\\' | ':') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let kept = kept.trim().trim_start_matches('.').trim();
    if kept.is_empty() {
        return "download".to_owned();
    }
    if kept.chars().count() <= MAX_NAME_CHARS {
        return kept.to_owned();
    }
    // What it is stays in sight, however long what it is called.
    let (stem, ending) = match kept.rsplit_once('.') {
        Some((stem, ending)) if ending.chars().count() <= 12 => (stem, format!(".{ending}")),
        _ => (kept, String::new()),
    };
    let room = MAX_NAME_CHARS - ending.chars().count();
    let stem: String = stem.chars().take(room).collect();
    format!("{}{ending}", stem.trim_end())
}

/// The first of `name`, `name 2`, `name 3` that `taken` says is free.
fn free(folder: &Path, name: &str, taken: impl Fn(&Path) -> bool) -> Option<(PathBuf, String)> {
    let (stem, ending) = match name.rsplit_once('.') {
        Some((stem, ending)) if !stem.is_empty() => (stem, format!(".{ending}")),
        _ => (name, String::new()),
    };
    (1..1000).find_map(|number| {
        let name = match number {
            1 => name.to_owned(),
            _ => format!("{stem} {number}{ending}"),
        };
        let path = folder.join(&name);
        (!taken(&path)).then_some((path, name))
    })
}

fn placed(id: u64, suggested: &str) -> Option<(PathBuf, String)> {
    LIST.with_borrow_mut(|list| {
        let folder = list.folder.clone()?;
        fs::create_dir_all(&folder).ok()?;
        let name = safe_name(suggested);
        let found = free(&folder, &name, |path| {
            // A link that leads nowhere is there too, and would be written through.
            let there = path.symlink_metadata().is_ok();
            there
                || list
                    .entries
                    .iter()
                    .any(|entry| entry.going.is_some() && entry.path.as_deref() == Some(path))
        })?;
        let entry = list.entries.iter_mut().find(|entry| entry.id == id)?;
        entry.path = Some(found.0.clone());
        entry.name.clone_from(&found.1);
        Some(found)
    })
}

fn ended(id: u64, error: Option<String>) {
    let ended = LIST.with_borrow_mut(|list| {
        let entry = list.entries.iter_mut().find(|entry| entry.id == id)?;
        let going = entry.going.take();
        // One that was stopped was said to be when it was.
        if entry.state == Fetched::Going {
            entry.state = error.map_or(Fetched::Done, Fetched::Failed);
        }
        let failed = entry.state != Fetched::Done;
        Some((going, entry.path.clone(), entry.from.clone(), failed))
    });
    let Some((going, path, from, failed)) = ended else {
        return;
    };
    drop(going);
    let Some(path) = path else { return };
    if failed {
        // What came of it is of no use, and was nothing before it.
        let _ = fs::remove_file(path);
    } else {
        mark(&path, &from);
    }
}

fn file_url(path: &Path) -> Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

/// Says that a file came from the web: macOS looks at it, and asks, before it is run.
fn mark(path: &Path, from: &str) {
    let text = NSString::from_str;
    let says = NSMutableDictionary::<NSString, AnyObject>::new();
    says.insert(
        &*text("LSQuarantineType"),
        &*text("LSQuarantineTypeWebDownload"),
    );
    says.insert(&*text("LSQuarantineAgentName"), &*text("Jian"));
    if let Some(from) = NSURL::URLWithString(&text(from)) {
        says.insert(&*text("LSQuarantineDataURL"), &*from);
    }
    // SAFETY: what that key asks for is a dictionary of these.
    let marked = unsafe {
        file_url(path).setResourceValue_forKey_error(Some(&says), NSURLQuarantinePropertiesKey)
    };
    if let Err(error) = marked {
        tracing::warn!(error = %error.localizedDescription(), "a download could not be marked as one");
    }
}

/// What an agent's pages brought, the last one first.
pub fn told(agent: &str) -> Vec<Download> {
    LIST.with_borrow(|list| {
        let of = list.entries.iter().filter(|entry| entry.agent == agent);
        of.map(|entry| {
            let (received, total) = entry.going.as_ref().map_or((0, 0), |(download, _)| {
                let progress = download.progress();
                (progress.completedUnitCount(), progress.totalUnitCount())
            });
            Download {
                id: entry.id,
                name: entry.name.clone(),
                received: u64::try_from(received).unwrap_or(0),
                // What is not known is said as less than nothing.
                total: u64::try_from(total).ok().filter(|total| *total > 0),
                state: entry.state.clone(),
            }
        })
        .collect()
    })
}

/// Ends one that goes on.
pub fn cancel(id: u64) {
    let going = LIST.with_borrow_mut(|list| {
        let entry = list.entries.iter_mut().find(|entry| entry.id == id)?;
        let (download, _) = entry.going.as_ref()?;
        entry.state = Fetched::Cancelled;
        Some(download.clone())
    });
    if let Some(download) = going {
        // SAFETY: on the main thread. With no one to answer it only ends.
        unsafe { download.cancel(None) };
        ended(id, None);
    }
}

/// Where one that is done is, if it still is.
fn there(id: u64) -> Option<PathBuf> {
    LIST.with_borrow(|list| {
        let entry = list.entries.iter().find(|entry| entry.id == id)?;
        let path = entry.path.clone().filter(|path| path.exists());
        path.filter(|_| entry.state == Fetched::Done)
    })
}

/// Opens one, as the person would. `false` when it is not there any more.
pub fn open(id: u64) -> bool {
    there(id).is_some_and(|path| NSWorkspace::sharedWorkspace().openURL(&file_url(&path)))
}

/// Shows one where it is.
pub fn reveal(id: u64) -> bool {
    there(id).is_some_and(|path| {
        let urls = NSArray::from_retained_slice(&[file_url(&path)]);
        NSWorkspace::sharedWorkspace().activateFileViewerSelectingURLs(&urls);
        true
    })
}

/// Takes those that ended out of the list. The files stay.
pub fn forget(agent: &str) {
    LIST.with_borrow_mut(|list| {
        list.entries
            .retain(|entry| entry.agent != agent || entry.going.is_some());
    });
}

/// The app ends, and with it what goes on.
pub fn end() {
    let going: Vec<u64> = LIST.with_borrow(|list| {
        let going = list.entries.iter().filter(|entry| entry.going.is_some());
        going.map(|entry| entry.id).collect()
    });
    going.into_iter().for_each(cancel);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_of_the_folder_and_hides_nothing() {
        for (suggested, name) in [
            ("report.pdf", "report.pdf"),
            ("../../.ssh/authorized_keys", "-..-.ssh-authorized_keys"),
            ("/etc/hosts", "-etc-hosts"),
            (".zshrc", "zshrc"),
            ("..", "download"),
            ("", "download"),
            ("  a b.txt ", "a b.txt"),
            ("photo\u{202e}gpj.exe", "photogpj.exe"),
            ("one\ntwo\0.txt", "onetwo.txt"),
            ("C:\\temp\\x.exe", "C--temp-x.exe"),
            ("relatório — 日本.pdf", "relatório — 日本.pdf"),
        ] {
            assert_eq!(safe_name(suggested), name, "{suggested:?}");
        }
        let long = safe_name(&format!("{}.tar.gz", "a".repeat(400)));
        assert_eq!(long.chars().count(), MAX_NAME_CHARS);
        assert_eq!(long.rsplit('.').next(), Some("gz"));
    }

    #[test]
    fn what_is_there_is_never_written_over() {
        let folder = Path::new("/downloads");
        let free = |name: &str, taken: &[&str]| {
            let is = |path: &Path| taken.iter().any(|one| path == folder.join(one));
            free(folder, name, is).unwrap().1
        };
        assert_eq!(free("a.pdf", &[]), "a.pdf");
        assert_eq!(free("a.pdf", &["a.pdf", "a 2.pdf"]), "a 3.pdf");
        assert_eq!(free("README", &["README"]), "README 2");
    }
}
