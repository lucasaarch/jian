//! The document: Markdown as a `docx`.

use std::fmt::Write as _;

use zip::result::ZipError;

use super::{content_types, esc, pack, part, root_rels};

const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

/// How a run of text looks: Word has no style sheet here, so each run says it.
#[derive(Clone, Copy, Default)]
struct Look {
    bold: bool,
    italic: bool,
    mono: bool,
    /// Half-points; 0 leaves it to Word's default.
    size: u32,
}

fn run(text: &str, look: Look) -> String {
    let mut props = String::new();
    if look.mono {
        props.push_str("<w:rFonts w:ascii=\"Courier New\" w:hAnsi=\"Courier New\"/>");
    }
    if look.bold {
        props.push_str("<w:b/>");
    }
    if look.italic {
        props.push_str("<w:i/>");
    }
    if look.size > 0 {
        let _ = write!(props, "<w:sz w:val=\"{}\"/>", look.size);
    }
    format!(
        "<w:r><w:rPr>{props}</w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>",
        esc(text)
    )
}

/// `text` as runs, with `**bold**` and `` `code` `` honoured and their marks removed.
fn runs(text: &str, base: Look) -> String {
    let mut out = String::new();
    let mut look = base;
    let mut rest = text;
    while !rest.is_empty() {
        let next = rest
            .find("**")
            .map(|i| (i, 2))
            .into_iter()
            .chain(rest.find('`').map(|i| (i, 1)))
            .min();
        let Some((at, width)) = next else {
            out.push_str(&run(rest, look));
            break;
        };
        if at > 0 {
            out.push_str(&run(&rest[..at], look));
        }
        if width == 2 {
            look.bold = !look.bold || base.bold;
        } else {
            look.mono = !look.mono || base.mono;
        }
        rest = &rest[at + width..];
    }
    out
}

fn paragraph(content: &str, indent: bool) -> String {
    let indent = if indent {
        "<w:ind w:left=\"720\" w:hanging=\"360\"/>"
    } else {
        ""
    };
    format!("<w:p><w:pPr><w:spacing w:after=\"160\"/>{indent}</w:pPr>{content}</w:p>")
}

/// The list marker at the start of `line`, with the text after it.
fn list_item(line: &str) -> Option<(String, &str)> {
    if let Some(rest) = ["- ", "* ", "+ "].iter().find_map(|m| line.strip_prefix(m)) {
        return Some(("\u{2022} ".to_owned(), rest));
    }
    let digits = line.chars().take_while(char::is_ascii_digit).count();
    let rest = line[digits..]
        .strip_prefix(['.', ')'])
        .and_then(|r| r.strip_prefix(' '))?;
    (digits > 0).then(|| (format!("{}. ", &line[..digits]), rest))
}

/// Markdown as a Word document: headings, paragraphs, lists, quotes and code blocks. Tables and
/// images stay as the text they are written in.
pub(crate) fn docx(markdown: &str) -> Result<Vec<u8>, ZipError> {
    let mut body = String::new();
    let mut pending = String::new();
    let mut code = false;
    let flush = |body: &mut String, pending: &mut String| {
        if !pending.is_empty() {
            body.push_str(&paragraph(&runs(pending, Look::default()), false));
            pending.clear();
        }
    };
    for line in markdown.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            flush(&mut body, &mut pending);
            code = !code;
            continue;
        }
        if code {
            let look = Look {
                mono: true,
                ..Look::default()
            };
            body.push_str(&paragraph(&run(line, look), false));
            continue;
        }
        let hashes = trimmed.chars().take_while(|c| *c == '#').count();
        if trimmed.is_empty() {
            flush(&mut body, &mut pending);
        } else if (1..=6).contains(&hashes) && trimmed[hashes..].starts_with(' ') {
            flush(&mut body, &mut pending);
            let size = [40, 32, 28, 26, 24, 22][hashes - 1];
            let look = Look {
                bold: true,
                size,
                ..Look::default()
            };
            body.push_str(&paragraph(&runs(trimmed[hashes..].trim(), look), false));
        } else if let Some((marker, text)) = list_item(trimmed) {
            flush(&mut body, &mut pending);
            let content = format!(
                "{}{}",
                run(&marker, Look::default()),
                runs(text, Look::default())
            );
            body.push_str(&paragraph(&content, true));
        } else if let Some(quote) = trimmed.strip_prefix('>') {
            flush(&mut body, &mut pending);
            let look = Look {
                italic: true,
                ..Look::default()
            };
            body.push_str(&paragraph(&runs(quote.trim(), look), true));
        } else if trimmed.len() >= 3 && trimmed.chars().all(|c| matches!(c, '-' | '*' | '_')) {
            flush(&mut body, &mut pending);
        } else {
            if !pending.is_empty() {
                pending.push(' ');
            }
            pending.push_str(trimmed);
        }
    }
    flush(&mut body, &mut pending);
    pack(vec![
        content_types(
            "",
            &[(
                "word/document.xml".to_owned(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
            )],
        ),
        root_rels("word/document.xml"),
        part(
            "word/document.xml",
            format!("<w:document xmlns:w=\"{W}\"><w:body>{body}</w:body></w:document>"),
        ),
    ])
}
