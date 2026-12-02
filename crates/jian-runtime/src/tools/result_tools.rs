//! `read_result`: what was left out of a tool's result, read in pages or by what is looked for.
//!
//! Where a result is cut, the cut says the id the rest is read by: a number for one kept apart
//! (`jian_store`'s kept results), and `m<seq>.<part>` for one that is whole in the thread and only
//! shortened in what an older run is remembered by. Both are looked up in the run's own thread,
//! which the model does not name.

use std::fmt::Write as _;
use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_store::{Database, TenantCtx, ThreadId};
use serde_json::{Value, json};

use crate::results::floor;
use crate::tool::{Tool, ToolEnv};

/// The name of the tool. Its own results are pages already: none is kept again.
pub(crate) const READ_RESULT: &str = "read_result";

/// Room for the line that says which part a page is.
const HEADER: usize = 160;
/// The longest piece of a line shown where it matches, in bytes. A result can be one line.
const PIECE: usize = 400;

/// How the id of a file someone attached begins.
const ATTACHED: &str = "att_";
/// What is answered for an image, which the run then shows.
pub(crate) const IMAGE_BELOW: &str = "The image is after these results:";

async fn is_image(id: &str, env: &ToolEnv<'_>) -> Result<bool, String> {
    let image = env.db.attached_image(env.ctx, env.thread, id).await;
    image
        .map(|found| found.is_some())
        .map_err(|e| e.to_string())
}

pub(crate) fn result_tools() -> Vec<Arc<dyn Tool>> {
    vec![Arc::new(ReadResult)]
}

struct ReadResult;

impl Tool for ReadResult {
    fn name(&self) -> &'static str {
        READ_RESULT
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: READ_RESULT.to_owned(),
            description: "Reads what was cut out of a tool's result, instead of running the tool \
                          again. `id` is what the cut names as `result`. With `find`, only where \
                          that text is; else a page from `offset`. Also reads a file someone attached, \
                          text or image, by its att_ id."
                .to_owned(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "Such as 812, m41.0 or att_x." },
                    "find": { "type": "string", "description": "Text to look for, in any case." },
                    "offset": { "type": "integer", "description": "The byte to read from." }
                },
                "required": ["id"]
            }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn read_only(&self) -> bool {
        true
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let id = match &input["id"] {
                Value::String(id) => id.trim().to_owned(),
                Value::Number(id) => id.to_string(),
                _ => return Err("`id` is required: what the cut names as `result`".to_owned()),
            };
            if id.starts_with(ATTACHED) && is_image(&id, env).await? {
                return Ok(format!("{IMAGE_BELOW} {id}"));
            }
            let text = whole(&id, env.db, env.ctx, env.thread)
                .await?
                .ok_or_else(|| {
                    format!("there is no result {id} in this conversation, or it is kept no longer")
                })?;
            match input["find"].as_str().map(str::trim) {
                Some(needle) if !needle.is_empty() => Ok(found(&id, &text, needle, env.room)),
                _ => {
                    let offset = input["offset"].as_u64().unwrap_or(0);
                    page(
                        &id,
                        &text,
                        usize::try_from(offset).unwrap_or(usize::MAX),
                        env.room,
                    )
                }
            }
        })
    }
}

/// The whole of a result of `thread`, by the id a cut names.
pub(crate) async fn whole(
    id: &str,
    db: &Database,
    ctx: &TenantCtx,
    thread: &ThreadId,
) -> Result<Option<String>, String> {
    let read = if let Some((seq, part)) = id.strip_prefix('m').and_then(|at| at.split_once('.')) {
        let (Ok(seq), Ok(part)) = (seq.parse(), part.parse()) else {
            return Ok(None);
        };
        db.message_result(ctx, thread, seq, part).await
    } else if id.starts_with(ATTACHED) {
        db.attached_text(ctx, thread, id).await
    } else if let Ok(number) = id.parse() {
        db.kept_result(ctx, thread, number).await
    } else {
        return Ok(None);
    };
    read.map_err(|e| e.to_string())
}

/// The part of `text` from `offset` that fits `room`, and where to read on.
fn page(id: &str, text: &str, offset: usize, room: usize) -> Result<String, String> {
    if offset >= text.len() && offset > 0 {
        return Err(format!("result {id} has only {} bytes", text.len()));
    }
    let from = floor(text, offset);
    let mut to = floor(text, from + room.saturating_sub(HEADER));
    if to < text.len() {
        // On a line's end when one is near.
        if let Some(end) = text[from..to].rfind('\n')
            && end * 5 >= (to - from) * 4
        {
            to = from + end + 1;
        }
    }
    let of = text.len();
    let on = if to < of {
        format!("read on with offset={to}")
    } else {
        "the end of it".to_owned()
    };
    Ok(format!(
        "[result {id}, bytes {from} to {to} of {of}; {on}]\n{}",
        &text[from..to]
    ))
}

/// Where `needle` is in `text`, each place with the offset to read on from.
fn found(id: &str, text: &str, needle: &str, room: usize) -> String {
    let needle = needle.to_lowercase();
    let mut out = String::new();
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let mut from = 0;
        while from < line.len() {
            let to = floor(line, from + PIECE);
            // A match across two pieces is in the start of the second one or the end of the first.
            let seen = &line[from..floor(line, to + needle.len())];
            if seen.to_lowercase().contains(&needle) {
                let hit = format!("{}: {}\n", at + from, seen.trim_end());
                if out.len() + hit.len() + HEADER > room {
                    let _ = write!(out, "[more places than shown: look for something narrower]");
                    return out;
                }
                out.push_str(&hit);
            }
            from = to;
        }
        at += line.len();
    }
    if out.is_empty() {
        return format!("that text is nowhere in the {at} bytes of result {id}");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pages_of_a_result_are_the_whole_of_it() {
        let text = format!("{}\n{}", "a line of é\n".repeat(900), "x".repeat(9_000));
        let (mut read, mut offset, mut pages) = (String::new(), 0, 0);
        while offset < text.len() {
            let page = page("7", &text, offset, 2_000).unwrap();
            assert!(page.len() <= 2_000);
            let (header, body) = page.split_once('\n').unwrap();
            read.push_str(body);
            offset = header.split_once("offset=").map_or(text.len(), |(_, on)| {
                on.trim_end_matches(']').parse().unwrap()
            });
            pages += 1;
            assert!(pages < 100, "{header}");
        }
        assert_eq!(read, text);
        assert!(page("7", &text, text.len(), 2_000).is_err());
        assert!(page("7", "", 0, 2_000).is_ok());
    }

    #[test]
    fn what_is_looked_for_is_shown_where_it_is_in_lines_and_in_one_long_one() {
        let text = format!(
            "{}ERROR: no pears\n{}",
            "fine\n".repeat(500),
            "fine\n".repeat(500)
        );
        let shown = found("7", &text, "error", 4_000);
        assert_eq!(shown, "2500: ERROR: no pears\n");
        let long = format!("{}ERROR{}", "é".repeat(5_000), "é".repeat(5_000));
        let shown = found("7", &long, "Error", 4_000);
        let at: usize = shown.split_once(':').unwrap().0.parse().unwrap();
        assert!(
            long[at..].starts_with('é') && shown.contains("ERROR"),
            "{shown}"
        );
        assert!(found("7", &text, "apple", 4_000).contains("nowhere"));
        let many = found("7", &text, "fine", 1_000);
        assert!(many.len() <= 1_000 && many.ends_with("narrower]"), "{many}");
    }
}
