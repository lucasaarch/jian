//! What the model reads of a plan: what it asked for when it went well, and when it did not what
//! was done all the same, so nothing that changed something is done twice.

use std::fmt::Write as _;

use super::meter::TEXT_BYTES;
use super::shape::shape;
use super::value::Val;

/// The most of a failure's own words.
const WORDS: usize = 1_000;
/// The most of a shape.
const SHAPE: usize = 800;
/// A result this small is shown when the plan did not say what to give back.
const SMALL: u64 = 4_096;

/// How a step went.
#[derive(Clone, Debug, Default)]
pub(crate) struct Tally {
    pub(crate) name: String,
    pub(crate) total: usize,
    pub(crate) worked: usize,
    pub(crate) failed: usize,
    pub(crate) first_failure: Option<String>,
    /// A call that changes something was sent and has not answered.
    pub(crate) open_write: bool,
}

/// The start of `text` in at most `bytes`.
pub(crate) fn start(text: &str, bytes: usize) -> &str {
    let mut end = text.len().min(bytes);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

pub(crate) fn words(text: &str) -> &str {
    start(text, WORDS)
}

/// The most that is said of calls that failed.
const FAILURES: usize = 1_500;

/// Calls that failed in steps that went on: they are in the results, and must not be missed.
pub(crate) fn failures(tallies: &[Tally]) -> String {
    let mut out = String::new();
    for tally in tallies.iter().filter(|tally| tally.failed > 0) {
        let _ = write!(
            out,
            "\n[{}: {} of {} calls failed, each left {{error}} in its place; the first: {}]",
            tally.name,
            tally.failed,
            tally.total,
            start(tally.first_failure.as_deref().unwrap_or_default(), 300),
        );
    }
    out.truncate(start(&out, FAILURES).len());
    out
}

/// What was done before the plan stopped.
pub(crate) fn done(tallies: &[Tally]) -> String {
    let mut out = String::new();
    for tally in tallies {
        let sep = if out.is_empty() { "Done: " } else { ", " };
        let _ = write!(
            out,
            "{sep}{} {} of {}",
            tally.name, tally.worked, tally.total
        );
        if tally.open_write {
            out.push_str(" (one more was sent and did not answer: check whether it happened)");
        }
    }
    if out.is_empty() {
        "Nothing was called.".to_owned()
    } else {
        format!("{out}. What worked is kept under its name; do not do it again.")
    }
}

/// The text of what the plan gives back, or its shape when it would not fit.
pub(crate) fn output(value: &Val, room: usize) -> Result<String, String> {
    if value.weight() <= 4 * TEXT_BYTES as u64 {
        let text = match value {
            Val::Str(text) => text.to_string(),
            Val::Undef => "undefined".to_owned(),
            other => other.json().to_string(),
        };
        if text.len() <= room {
            return Ok(text);
        }
    }
    Err(format!(
        "The output is over the {room} bytes that fit. It is kept as `output`: {}\nSelect less of \
         it, with {{\"steps\": [], \"output\": …}}.",
        shape(value, SHAPE)
    ))
}

/// What a plan without an `output` gives back of one result.
pub(crate) fn kept(name: &str, value: &Val) -> String {
    if value.weight() <= SMALL {
        return format!("{name}: {}", value.json());
    }
    format!("{name} (kept, not shown): {}", shape(value, SHAPE))
}
