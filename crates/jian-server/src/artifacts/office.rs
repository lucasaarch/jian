//! The Office files an artifact is downloaded as, written here with no browser: a spreadsheet
//! (`xlsx`) from a sheet's CSV, a document (`docx`) from Markdown and slides (`pptx`) from a
//! deck.
//!
//! All three are a zip of XML parts, so they share [`pack`]. Each is the smallest package that
//! the Office programs open, with no style sheet and no picture: a document is drawn with
//! direct formatting, a sheet keeps its formulas as formulas (Excel works them out on opening),
//! and a slide is the *text* of its HTML. Slides are HTML that only a browser can draw, so a
//! picture of them is the job of the renderer a gateway may have (`ArtifactRenderer`).
//!
//! Every text that reaches an XML part goes through [`esc`], which also drops the characters XML
//! cannot hold at all: one stray control character in a title would make the file unreadable.

use std::fmt::Write as _;
use std::io::{Cursor, Write};

use zip::result::ZipError;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const RELS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE_REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";

mod document;
mod presentation;
mod spreadsheet;

pub(crate) use document::docx;
pub(crate) use presentation::pptx;
pub(crate) use spreadsheet::xlsx;

/// Zips `parts`, in order (the content types first, as Office readers expect).
fn pack(parts: Vec<(String, String)>) -> Result<Vec<u8>, ZipError> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, body) in parts {
        zip.start_file(name, options)?;
        zip.write_all(body.as_bytes())?;
    }
    Ok(zip.finish()?.into_inner())
}

fn part(name: &str, body: impl AsRef<str>) -> (String, String) {
    (name.to_owned(), format!("{XML}{}", body.as_ref()))
}

/// What `write` appends for each of `items`, one after the other.
fn joined<T>(items: impl IntoIterator<Item = T>, mut write: impl FnMut(&mut String, T)) -> String {
    let mut out = String::new();
    for item in items {
        write(&mut out, item);
    }
    out
}

/// `text` as XML character data or an attribute value.
fn esc(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' | '\n' | '\r' => out.push(c),
            // XML 1.0 has no room for these, even escaped.
            c if c < ' ' || c == '\u{fffe}' || c == '\u{ffff}' => {}
            c => out.push(c),
        }
    }
    out
}

fn content_types(defaults: &str, overrides: &[(String, &str)]) -> (String, String) {
    let overrides = joined(overrides, |out, (name, kind)| {
        let _ = write!(
            out,
            "<Override PartName=\"/{name}\" ContentType=\"{kind}\"/>"
        );
    });
    part(
        "[Content_Types].xml",
        format!(
            "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
             <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
             <Default Extension=\"xml\" ContentType=\"application/xml\"/>{defaults}{overrides}</Types>"
        ),
    )
}

/// A relationships part: `(id, type, target)` for each.
fn relationships(name: &str, rels: &[(String, &str, String)]) -> (String, String) {
    let rels = joined(rels, |out, (id, kind, target)| {
        let _ = write!(
            out,
            "<Relationship Id=\"{id}\" Type=\"{OFFICE_REL}/{kind}\" Target=\"{target}\"/>"
        );
    });
    part(
        name,
        format!("<Relationships xmlns=\"{RELS}\">{rels}</Relationships>"),
    )
}

fn root_rels(target: &str) -> (String, String) {
    relationships(
        "_rels/.rels",
        &[("rId1".to_owned(), "officeDocument", target.to_owned())],
    )
}
