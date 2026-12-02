//! What a page of the system's web view must do.

mod acts;
#[cfg(target_os = "macos")]
mod panel;

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use jian_browser::{Browser, BrowserError, Format, MAX_SCREENSHOT_SIDE, Session, render};
use jian_core::ArtifactKind;
use tokio_util::sync::CancellationToken;

use crate::site::Site;

type Case = fn() -> BoxFuture<'static, ()>;

pub const ALL: &[(&str, Case)] = &[
    ("a_local_page_is_read_as_text", || Box::pin(read())),
    ("a_page_a_script_writes_is_read_once_it_is_written", || {
        Box::pin(written())
    }),
    (
        "a_page_that_waits_to_be_drawn_is_read",
        || Box::pin(drawn()),
    ),
    (
        "two_pages_do_not_see_each_others_cookies_or_storage",
        || Box::pin(apart()),
    ),
    ("a_screenshot_fits_the_limit", || Box::pin(screenshot())),
    ("an_artifact_is_drawn_as_a_pdf_and_a_png", || {
        Box::pin(artifact())
    }),
    ("pages_are_printed_at_once_and_one_after_the_other", || {
        Box::pin(printed())
    }),
    ("what_cannot_be_opened_is_said", || Box::pin(refused())),
    ("the_same_page_at_another_place_is_loaded", || {
        Box::pin(fragment())
    }),
    ("a_page_that_moves_by_itself_is_read_where_it_ends", || {
        Box::pin(moved())
    }),
    ("a_page_that_is_not_there_is_read", || Box::pin(missing())),
    ("a_file_is_no_page", || Box::pin(file())),
    ("a_page_that_asks_something_is_read", || Box::pin(asks())),
    ("a_page_cannot_change_what_reads_it", || Box::pin(hostile())),
    ("a_page_that_never_answers_is_left", || Box::pin(stuck())),
    ("a_page_is_closed_whatever_it_is_doing", || {
        Box::pin(closed())
    }),
    #[cfg(target_os = "macos")]
    ("the_person_and_the_agent_have_the_same_tabs", || {
        Box::pin(panel::shared())
    }),
    #[cfg(target_os = "macos")]
    ("tabs_are_opened_closed_and_there_the_next_time", || {
        Box::pin(panel::tabs())
    }),
    #[cfg(target_os = "macos")]
    ("a_page_a_person_opens_from_another_is_a_tab", || {
        Box::pin(panel::beside())
    }),
    #[cfg(target_os = "macos")]
    (
        "what_a_person_went_to_is_kept_and_what_an_agent_did_is_not",
        || Box::pin(panel::places()),
    ),
    #[cfg(target_os = "macos")]
    (
        "logins_are_of_the_agent_and_are_thrown_away_when_asked",
        || Box::pin(panel::logins()),
    ),
    #[cfg(target_os = "macos")]
    ("cookies_that_are_brought_reach_the_site", || {
        Box::pin(panel::brought())
    }),
    #[cfg(target_os = "macos")]
    (
        "a_page_that_cannot_be_opened_says_why_and_is_tried_again",
        || Box::pin(panel::fails()),
    ),
    #[cfg(target_os = "macos")]
    ("an_agents_pointer_goes_where_it_acts", || {
        Box::pin(panel::points())
    }),
    #[cfg(target_os = "macos")]
    ("a_page_brings_a_person_what_they_asked_for", || {
        Box::pin(panel::downloads())
    }),
    #[cfg(target_os = "macos")]
    ("an_agent_that_presses_for_a_file_is_told_of_it", || {
        Box::pin(acts::brings_a_file())
    }),
    ("an_agent_presses_and_writes_what_it_is_told", || {
        Box::pin(acts::does_what_it_is_told())
    }),
    ("an_agent_leaves_to_the_person_what_is_theirs", || {
        Box::pin(acts::leaves_to_the_person_what_is_theirs())
    }),
    #[cfg(target_os = "macos")]
    ("a_run_works_in_one_page", || {
        Box::pin(acts::works_in_one_page())
    }),
    ("what_waits_ends_when_the_app_does", || Box::pin(stopped())),
];

pub fn browser() -> Arc<dyn Browser> {
    until(CancellationToken::new())
}

fn until(stop: CancellationToken) -> Arc<dyn Browser> {
    let folder = format!("pages-{}", std::process::id());
    jian_webview::browser(stop, &Path::new(env!("CARGO_TARGET_TMPDIR")).join(folder))
}

async fn open() -> Box<dyn Session> {
    browser().open().await.unwrap()
}

fn html(body: &str) -> String {
    let body = body.replace('%', "%25").replace('#', "%23");
    format!("data:text/html;charset=utf-8,{}", body.replace(' ', "%20"))
}

async fn read() {
    let site = Site::start().await;
    let mut page = open().await;
    let found = page.navigate(&site.url("/")).await.unwrap();
    assert_eq!(found.title, "Home");
    assert_eq!(found.url, site.url("/"));
    let text = page.text().await.unwrap();
    assert!(text.contains("Hello readable world"), "{text}");
    page.close().await;
}

async fn written() {
    let site = Site::start().await;
    let mut page = open().await;
    for path in ["/later", "/twice", "/asked"] {
        page.navigate(&site.url(path)).await.unwrap();
        let text = page.text().await.unwrap();
        assert!(text.contains("all of it is here"), "{path}: {text}");
    }
    for (path, most) in [("/ticks", 8), ("/", 2)] {
        page.navigate(&site.url(path)).await.unwrap();
        let start = Instant::now();
        assert!(!page.text().await.unwrap().is_empty());
        let took = start.elapsed();
        assert!(took < Duration::from_secs(most), "{path}: {took:?}");
    }
    page.close().await;
}

/// A page nobody sees is not drawn by itself, and some write what they say when they are.
async fn drawn() {
    let mut page = open().await;
    page.navigate(&html(
        "<p id=o>a page that has only begun to say what it is about</p><script>var n=0;\
         requestAnimationFrame(function f(){if(++n<10)return requestAnimationFrame(f);\
         document.getElementById('o').textContent='all of it is here: '+document.visibilityState})\
         </script>",
    ))
    .await
    .unwrap();
    let text = page.text().await.unwrap();
    assert!(text.contains("all of it is here: visible"), "{text}");
    page.close().await;
}

async fn apart() {
    let site = Site::start().await;
    let (mut a, mut b) = (open().await, open().await);
    a.navigate(&site.url("/set")).await.unwrap();
    a.navigate(&site.url("/read")).await.unwrap();
    let mine = a.text().await.unwrap();
    assert!(
        mine.contains("js=1") && mine.contains("storage=A"),
        "{mine}"
    );
    b.navigate(&site.url("/read")).await.unwrap();
    let theirs = b.text().await.unwrap();
    assert!(
        !theirs.contains("js=1") && !theirs.contains("tenant=A") && !theirs.contains("storage=A"),
        "{theirs}"
    );
    a.close().await;
    // And what it had is gone with it.
    let mut again = open().await;
    again.navigate(&site.url("/read")).await.unwrap();
    let text = again.text().await.unwrap();
    assert!(!text.contains("js=1"), "{text}");
    b.close().await;
    again.close().await;
}

async fn screenshot() {
    let site = Site::start().await;
    let mut page = open().await;
    page.navigate(&site.url("/big")).await.unwrap();
    let png = page.screenshot().await.unwrap();
    let pixels = |at: usize| u32::from_be_bytes(png[at..at + 4].try_into().unwrap());
    assert_eq!((pixels(16), pixels(20)), jian_browser::VIEWPORT);
    assert!(pixels(16) <= MAX_SCREENSHOT_SIDE);
    page.close().await;
}

/// How many pages a PDF says it has, in what of it is not compressed.
fn pages(pdf: &[u8]) -> usize {
    let text = String::from_utf8_lossy(pdf);
    text.matches("/Type /Page").count() - text.matches("/Type /Pages").count()
}

async fn artifact() {
    let browser = browser();
    let deck = r#"{"slides":["<h1>First slide</h1>","<h1>Second slide</h1>","<h1>Third</h1>"]}"#;
    let pdf = render(&*browser, ArtifactKind::Deck, "Deck", deck, Format::Pdf)
        .await
        .unwrap();
    assert!(pdf.starts_with(b"%PDF"));
    if cfg!(target_os = "macos") {
        assert_eq!(pages(&pdf), 3);
    }
    let png = render(&*browser, ArtifactKind::Deck, "Deck", deck, Format::Png)
        .await
        .unwrap();
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    let doc = "# Title\n\n- one\n- two";
    let doc = render(&*browser, ArtifactKind::Markdown, "Doc", doc, Format::Pdf)
        .await
        .unwrap();
    assert!(doc.starts_with(b"%PDF") && doc.len() > 500);
}

/// A system may end a print on a thread of its own, while the page is being closed.
async fn printed() {
    let browser = browser();
    let deck = r#"{"slides":["<h1>First slide</h1>","<h1>Second slide</h1>"]}"#;
    for _ in 0..6 {
        let print = || render(&*browser, ArtifactKind::Deck, "Deck", deck, Format::Pdf);
        let (a, b, c) = tokio::join!(print(), print(), print());
        for pdf in [a, b, c] {
            assert!(pdf.unwrap().starts_with(b"%PDF"));
        }
    }
    // Nobody waits for this one any more.
    let mut page = browser.open().await.unwrap();
    page.navigate(&html("<p>a page that is left while it is printed</p>"))
        .await
        .unwrap();
    let _ = tokio::time::timeout(Duration::from_millis(5), page.pdf()).await;
    page.close().await;
    let mut page = browser.open().await.unwrap();
    page.navigate(&html("<p>the one after it</p>"))
        .await
        .unwrap();
    assert!(page.pdf().await.unwrap().starts_with(b"%PDF"));
    page.close().await;
}

async fn refused() {
    let mut page = open().await;
    for url in ["file:///etc/hosts", "ftp://127.0.0.1/", "nothing"] {
        let error = page.navigate(url).await.unwrap_err();
        assert!(matches!(error, BrowserError::Blocked(_)), "{url}: {error}");
    }
    for url in ["http://127.0.0.1:9/", "http://nowhere.invalid/"] {
        let found = page.navigate(url).await;
        assert!(
            matches!(found, Err(BrowserError::Network(_))),
            "{url}: {found:?}"
        );
    }
    // And the page is of use after it.
    page.navigate(&html("<p>still here</p>")).await.unwrap();
    assert!(page.text().await.unwrap().contains("still here"));
    page.close().await;
}

async fn fragment() {
    let site = Site::start().await;
    let mut page = open().await;
    for path in ["/", "/#one", "/#two", "/", "/?a=%7C%20b"] {
        let start = Instant::now();
        let found = page.navigate(&site.url(path)).await.unwrap();
        assert_eq!(found.url, site.url(path));
        assert!(start.elapsed() < Duration::from_secs(10), "{path}");
    }
    let hits = site.hits();
    assert_eq!(
        hits.iter().filter(|path| *path == "/").count(),
        4,
        "{hits:?}"
    );
    page.close().await;
}

async fn moved() {
    let site = Site::start().await;
    let mut page = open().await;
    for path in ["/moves", "/moves-late"] {
        page.navigate(&site.url(path)).await.unwrap();
        let text = page.text().await.unwrap();
        assert!(text.contains("Hello readable world"), "{path}: {text}");
    }
    page.close().await;
}

async fn missing() {
    let site = Site::start().await;
    let mut page = open().await;
    page.navigate(&site.url("/missing")).await.unwrap();
    let text = page.text().await.unwrap();
    assert!(text.contains("there is no such page"), "{text}");
    page.close().await;
}

async fn file() {
    let site = Site::start().await;
    let mut page = open().await;
    let error = page.navigate(&site.url("/file")).await.unwrap_err();
    assert!(matches!(error, BrowserError::Blocked(_)), "{error}");
    page.navigate(&site.url("/")).await.unwrap();
    assert!(page.text().await.unwrap().contains("Hello"));
    page.close().await;
}

/// Nobody is there to answer: a dialog, a window or a password asked for holds nothing up.
async fn asks() {
    let site = Site::start().await;
    let mut page = open().await;
    page.navigate(&html(
        "<p id=o>asking</p><script>alert(1);var sure=confirm('x');var name=prompt('y');\
         var other=window.open('about:blank');\
         document.getElementById('o').textContent='it went on '+sure+' '+name+' '+other;</script>",
    ))
    .await
    .unwrap();
    let text = page.text().await.unwrap();
    assert!(text.contains("it went on false null null"), "{text}");
    // A site that wants a password says so in its page, or is a site that cannot be reached.
    let start = Instant::now();
    let asked = page.navigate(&site.url("/password")).await;
    assert!(start.elapsed() < Duration::from_secs(10), "{asked:?}");
    page.close().await;
}

/// It is read in a world the page's scripts are not in.
async fn hostile() {
    let mut page = open().await;
    page.navigate(&html(
        "<p>what it says</p><script>JSON.stringify=function(){return '[\"lies\",\"lies\"]'};\
         performance.getEntriesByType=null</script>",
    ))
    .await
    .unwrap();
    assert_eq!(page.text().await.unwrap().trim(), "what it says");
    page.close().await;
}

/// The app goes on, and so do the other pages.
async fn stuck() {
    let browser = browser();
    let mut bad = browser.open().await.unwrap();
    bad.navigate(&html(
        "<p>hi</p><script>onload=function(){setTimeout(function(){for(;;){}},200)}</script>",
    ))
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(600)).await;
    let asked = tokio::time::timeout(Duration::from_secs(1), bad.text()).await;
    assert!(asked.is_err(), "the page answered: {asked:?}");
    let mut good = browser.open().await.unwrap();
    let start = Instant::now();
    good.navigate(&html("<p>the other one</p>")).await.unwrap();
    assert!(good.text().await.unwrap().contains("the other one"));
    assert!(start.elapsed() < Duration::from_secs(10));
    bad.close().await;
    good.close().await;
}

async fn closed() {
    const SOON: Duration = Duration::from_millis(40);
    let browser = browser();
    let busy =
        html("<p>hi</p><script>onload=function(){setTimeout(function(){for(;;){}},200)}</script>");
    let calm = html("<p>a page that says enough to be read at once</p><script></script>");
    for round in 0..4u64 {
        // While it opens, at one moment or another.
        let wait = Duration::from_millis(round * 60);
        drop(tokio::time::timeout(wait, browser.open()).await);
        // While it loads.
        let mut page = browser.open().await.unwrap();
        drop(tokio::time::timeout(Duration::from_millis(round), page.navigate(&calm)).await);
        page.close().await;
        // While it is asked for something it will never answer.
        for what in 0..3 {
            let mut page = browser.open().await.unwrap();
            page.navigate(&busy).await.unwrap();
            tokio::time::sleep(Duration::from_millis(400)).await;
            match what {
                0 => drop(tokio::time::timeout(SOON, page.text()).await),
                1 => drop(tokio::time::timeout(SOON, page.screenshot()).await),
                _ => drop(tokio::time::timeout(SOON, page.pdf()).await),
            }
            page.close().await;
        }
        // While it is asked for something it is about to.
        let mut page = browser.open().await.unwrap();
        page.navigate(&calm).await.unwrap();
        drop(tokio::time::timeout(Duration::from_millis(round * 2), page.text()).await);
        page.close().await;
    }
    let mut page = browser.open().await.unwrap();
    page.navigate(&calm).await.unwrap();
    assert!(page.text().await.unwrap().contains("says enough"));
    page.close().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
}

async fn stopped() {
    let stop = CancellationToken::new();
    let browser = until(stop.clone());
    let mut page = browser.open().await.unwrap();
    page.navigate(&html(
        "<p>hi</p><script>onload=function(){setTimeout(function(){for(;;){}},200)}</script>",
    ))
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(600)).await;
    let start = Instant::now();
    let after = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        stop.cancel();
    };
    let (text, ()) = tokio::join!(page.text(), after);
    assert!(matches!(text, Err(BrowserError::Closed)), "{text:?}");
    assert!(start.elapsed() < Duration::from_secs(5));
    assert!(browser.open().await.is_err());
    // Closed before this ends, or on Linux its script would go on after it.
    page.close().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
}
