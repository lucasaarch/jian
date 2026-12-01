//! How a page is read, whatever the engine: every one of them runs an expression in the page.

use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use serde_json::Value;

use crate::{BrowserError, MAX_PDF_BYTES, MAX_SCREENSHOT_SIDE, MAX_TEXT_CHARS, Page};

/// How long a page is the same before it is taken to be written.
const QUIET: Duration = Duration::from_millis(500);
const QUIET_AND_SHORT: Duration = Duration::from_secs(2);
/// The longest one is waited for: some never stop changing, and some have nothing to say.
const MOST: Duration = Duration::from_secs(4);
const LOOK_EVERY: Duration = Duration::from_millis(100);
/// Fewer characters than this are a page that says it is loading.
const A_FEW_WORDS: u64 = 40;
/// How many scripts, characters and elements a page has, and how many things it asked for.
const WHAT_IS_THERE: &str = "(function(){var b=document.body;return [document.scripts.length,\
     b?b.innerText.length:0,document.getElementsByTagName('*').length,\
     performance.getEntriesByType?performance.getEntriesByType('resource').length:0]})()";

/// A page an expression can be run in.
pub trait Evaluates: Send + Sync {
    /// What `expression` is worth there, as JSON; null for what JSON does not say.
    fn evaluate<'a>(&'a self, expression: &'a str) -> BoxFuture<'a, Result<Value, BrowserError>>;
}

/// Where the page is and what it is called.
///
/// # Errors
/// What the engine says.
pub async fn page(page: &dyn Evaluates) -> Result<Page, BrowserError> {
    let found = page.evaluate("[location.href, document.title]").await?;
    let word = |at: usize| found[at].as_str().unwrap_or("").to_owned();
    Ok(Page {
        url: word(0),
        title: word(1),
    })
}

/// The text a person would read on the page, once it is written, at most [`MAX_TEXT_CHARS`].
///
/// # Errors
/// What the engine says.
pub async fn text(page: &dyn Evaluates) -> Result<String, BrowserError> {
    settle(page).await?;
    let text = page
        .evaluate("document.body ? document.body.innerText : ''")
        .await?;
    let text = text.as_str().unwrap_or("");
    Ok(match text.char_indices().nth(MAX_TEXT_CHARS) {
        Some((end, _)) => text[..end].to_owned(),
        None => text.to_owned(),
    })
}

/// Waits for a page its scripts write to be written: most are nearly empty when they have loaded.
/// Until what is on it, and what it asked for, has been the same a while ([`QUIET`], or
/// [`QUIET_AND_SHORT`] when it is a word or two), and no longer than [`MOST`].
pub(crate) async fn settle(page: &dyn Evaluates) -> Result<(), BrowserError> {
    let start = Instant::now();
    let (mut before, mut since) = (Value::Null, start);
    loop {
        let now = page.evaluate(WHAT_IS_THERE).await?;
        let (scripts, chars) = (now[0].as_u64(), now[1].as_u64());
        // With no script nothing more comes, and what cannot be told is not waited for.
        if scripts.unwrap_or(0) == 0 || start.elapsed() >= MOST {
            return Ok(());
        }
        if now == before {
            let short = chars.unwrap_or(0) < A_FEW_WORDS;
            if since.elapsed() >= if short { QUIET_AND_SHORT } else { QUIET } {
                return Ok(());
            }
        } else {
            (before, since) = (now, Instant::now());
        }
        tokio::time::sleep(LOOK_EVERY).await;
    }
}

/// The size a PNG says it has, from its header.
fn png_size(png: &[u8]) -> Option<(u32, u32)> {
    let word = |at: usize| {
        png.get(at..at + 4)
            .and_then(|b| <[u8; 4]>::try_from(b).ok())
            .map(u32::from_be_bytes)
    };
    if png.get(..8)? != b"\x89PNG\r\n\x1a\n" {
        return None;
    }
    Some((word(16)?, word(20)?))
}

/// `png`, when it is one and no side is over [`MAX_SCREENSHOT_SIDE`].
///
/// # Errors
/// [`BrowserError::Unsupported`] when it is not.
pub fn checked_png(png: Vec<u8>) -> Result<Vec<u8>, BrowserError> {
    match png_size(&png) {
        Some((w, h)) if w <= MAX_SCREENSHOT_SIDE && h <= MAX_SCREENSHOT_SIDE => Ok(png),
        _ => Err(BrowserError::Unsupported(
            "the screenshot is larger than the limit".to_owned(),
        )),
    }
}

/// `pdf`, when there is something in it and it is at most [`MAX_PDF_BYTES`].
///
/// # Errors
/// [`BrowserError::Unsupported`] when it is not.
pub fn checked_pdf(pdf: Vec<u8>) -> Result<Vec<u8>, BrowserError> {
    if pdf.is_empty() || pdf.len() > MAX_PDF_BYTES {
        return Err(BrowserError::Unsupported(
            "the PDF is empty or too large".to_owned(),
        ));
    }
    Ok(pdf)
}
