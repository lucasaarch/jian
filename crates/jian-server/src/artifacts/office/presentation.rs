//! The slides: a deck's text as a `pptx`.

use std::fmt::Write as _;

use zip::result::ZipError;

use super::{content_types, esc, joined, pack, part, relationships, root_rels};

/// The text a slide's HTML shows, one entry per line: what is not shown (scripts, styles, the
/// head) is left out and the usual entities are read. The first line is the slide's heading in
/// the file.
pub(crate) fn slide_lines(html: &str) -> Vec<String> {
    const HIDDEN: [&str; 5] = ["script", "style", "head", "noscript", "template"];
    const BLOCKS: [&str; 14] = [
        "p",
        "div",
        "br",
        "li",
        "ul",
        "ol",
        "tr",
        "section",
        "article",
        "table",
        "h1",
        "h2",
        "h3",
        "blockquote",
    ];
    let lower = html.to_ascii_lowercase();
    let mut text = String::new();
    let mut at = 0;
    while at < html.len() {
        let Some(open) = html[at..].find('<').map(|i| at + i) else {
            text.push_str(&html[at..]);
            break;
        };
        text.push_str(&html[at..open]);
        if lower[open..].starts_with("<!--") {
            at = lower[open..]
                .find("-->")
                .map_or(html.len(), |i| open + i + 3);
            continue;
        }
        let close = lower[open..].find('>').map_or(html.len(), |i| open + i + 1);
        let tag = &lower[open + 1..close.saturating_sub(1).max(open + 1)];
        let closing = tag.starts_with('/');
        let name: String = tag
            .trim_start_matches('/')
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        at = close;
        if !closing && HIDDEN.contains(&name.as_str()) {
            at = lower[close..]
                .find(&format!("</{name}"))
                .and_then(|i| lower[close + i..].find('>').map(|j| close + i + j + 1))
                .unwrap_or(html.len());
        } else if BLOCKS.contains(&name.as_str()) || (name.starts_with('h') && name.len() == 2) {
            text.push('\n');
            if name == "li" && !closing {
                text.push_str("\u{2022} ");
            }
        }
    }
    entities(&text)
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|line| !line.is_empty() && line != "\u{2022}")
        .collect()
}

/// `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#39;`, `&nbsp;` and `&#NN;` / `&#xHH;`, once.
fn entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';').filter(|e| *e <= 10) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let decoded = match &rest[1..end] {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            number => number
                .strip_prefix('#')
                .and_then(|n| match n.strip_prefix(['x', 'X']) {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => n.parse().ok(),
                })
                .and_then(char::from_u32),
        };
        if let Some(c) = decoded {
            out.push(c);
            rest = &rest[end + 1..];
        } else {
            out.push('&');
            rest = &rest[1..];
        }
    }
    out.push_str(rest);
    out
}

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const SLIDE: &str = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
const NS: &str = "xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" \
    xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" \
    xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\"";
const TREE: &str = "<p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>\
    <p:grpSpPr/>";
const CLR_MAP: &str = "<p:clrMap bg1=\"lt1\" tx1=\"dk1\" bg2=\"lt2\" tx2=\"dk2\" accent1=\"accent1\" \
    accent2=\"accent2\" accent3=\"accent3\" accent4=\"accent4\" accent5=\"accent5\" \
    accent6=\"accent6\" hlink=\"hlink\" folHlink=\"folHlink\"/>";

/// A text box at `(x, y)` of `(cx, cy)` EMU, one paragraph per line, at `size` hundredths of a
/// point.
fn text_box(
    id: u32,
    name: &str,
    geometry: [u32; 4],
    lines: &[String],
    size: u32,
    bold: bool,
) -> String {
    let [x, y, cx, cy] = geometry;
    let paragraphs = joined(lines, |out, line| {
        let _ = write!(
            out,
            "<a:p><a:r><a:rPr lang=\"en-US\" sz=\"{size}\" b=\"{}\">\
             <a:solidFill><a:srgbClr val=\"1F1F1F\"/></a:solidFill></a:rPr><a:t>{}</a:t></a:r></a:p>",
            u8::from(bold),
            esc(line)
        );
    });
    format!(
        "<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{name}\"/><p:cNvSpPr txBox=\"1\"/><p:nvPr/></p:nvSpPr>\
         <p:spPr><a:xfrm><a:off x=\"{x}\" y=\"{y}\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm>\
         <a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></p:spPr>\
         <p:txBody><a:bodyPr wrap=\"square\"><a:normAutofit/></a:bodyPr><a:lstStyle/>{paragraphs}</p:txBody></p:sp>"
    )
}

fn slide_xml(html: &str) -> String {
    let lines = slide_lines(html);
    let mut shapes = String::new();
    if let Some((heading, rest)) = lines.split_first() {
        shapes.push_str(&text_box(
            2,
            "Title",
            [457_200, 342_900, 11_277_600, 1_000_000],
            std::slice::from_ref(heading),
            3200,
            true,
        ));
        if !rest.is_empty() {
            shapes.push_str(&text_box(
                3,
                "Text",
                [457_200, 1_500_000, 11_277_600, 4_800_000],
                rest,
                2000,
                false,
            ));
        }
    }
    format!(
        "<p:sld {NS}><p:cSld><p:spTree>{TREE}{shapes}</p:spTree></p:cSld>\
         <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"
    )
}

fn theme() -> String {
    let fill = "<a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill>";
    let line = "<a:ln w=\"9525\"><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill></a:ln>";
    let colors = joined(
        [
            ("dk1", "000000"),
            ("lt1", "FFFFFF"),
            ("dk2", "1F1F1F"),
            ("lt2", "F2F2F2"),
            ("accent1", "4472C4"),
            ("accent2", "ED7D31"),
            ("accent3", "A5A5A5"),
            ("accent4", "FFC000"),
            ("accent5", "5B9BD5"),
            ("accent6", "70AD47"),
            ("hlink", "0563C1"),
            ("folHlink", "954F72"),
        ],
        |out, (name, value)| {
            let _ = write!(out, "<a:{name}><a:srgbClr val=\"{value}\"/></a:{name}>");
        },
    );
    let font = "<a:latin typeface=\"Arial\"/><a:ea typeface=\"\"/><a:cs typeface=\"\"/>";
    format!(
        "<a:theme xmlns:a=\"{A}\" name=\"Jian\"><a:themeElements>\
         <a:clrScheme name=\"Jian\">{colors}</a:clrScheme>\
         <a:fontScheme name=\"Jian\"><a:majorFont>{font}</a:majorFont><a:minorFont>{font}</a:minorFont></a:fontScheme>\
         <a:fmtScheme name=\"Jian\"><a:fillStyleLst>{fill}{fill}{fill}</a:fillStyleLst>\
         <a:lnStyleLst>{line}{line}{line}</a:lnStyleLst>\
         <a:effectStyleLst>{e}{e}{e}</a:effectStyleLst>\
         <a:bgFillStyleLst>{fill}{fill}{fill}</a:bgFillStyleLst></a:fmtScheme>\
         </a:themeElements></a:theme>",
        e = "<a:effectStyle><a:effectLst/></a:effectStyle>"
    )
}

/// A deck's slides as a `.pptx` file: one 16:9 slide each, with the text of its HTML (the
/// first line as the heading). No pictures and no layout: that takes the renderer.
pub(crate) fn pptx(slides: &[String]) -> Result<Vec<u8>, ZipError> {
    let mut overrides = vec![
        (
            "ppt/presentation.xml".to_owned(),
            "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
        ),
        (
            "ppt/slideMasters/slideMaster1.xml".to_owned(),
            "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml",
        ),
        (
            "ppt/slideLayouts/slideLayout1.xml".to_owned(),
            "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml",
        ),
        (
            "ppt/theme/theme1.xml".to_owned(),
            "application/vnd.openxmlformats-officedocument.theme+xml",
        ),
    ];
    let mut parts = Vec::new();
    let mut ids = String::new();
    let mut presentation_rels = vec![
        (
            "rId1".to_owned(),
            "slideMaster",
            "slideMasters/slideMaster1.xml".to_owned(),
        ),
        ("rId2".to_owned(), "theme", "theme/theme1.xml".to_owned()),
    ];
    for (i, html) in slides.iter().enumerate() {
        let n = i + 1;
        overrides.push((format!("ppt/slides/slide{n}.xml"), SLIDE));
        let _ = write!(ids, "<p:sldId id=\"{}\" r:id=\"rId{}\"/>", 255 + n, n + 2);
        presentation_rels.push((
            format!("rId{}", n + 2),
            "slide",
            format!("slides/slide{n}.xml"),
        ));
        parts.push(part(&format!("ppt/slides/slide{n}.xml"), slide_xml(html)));
        parts.push(relationships(
            &format!("ppt/slides/_rels/slide{n}.xml.rels"),
            &[(
                "rId1".to_owned(),
                "slideLayout",
                "../slideLayouts/slideLayout1.xml".to_owned(),
            )],
        ));
    }
    let mut files = vec![
        content_types("", &overrides),
        root_rels("ppt/presentation.xml"),
        part(
            "ppt/presentation.xml",
            format!(
                "<p:presentation {NS}><p:sldMasterIdLst><p:sldMasterId id=\"2147483648\" r:id=\"rId1\"/></p:sldMasterIdLst>\
                 <p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx=\"12192000\" cy=\"6858000\"/>\
                 <p:notesSz cx=\"6858000\" cy=\"9144000\"/></p:presentation>"
            ),
        ),
        relationships("ppt/_rels/presentation.xml.rels", &presentation_rels),
        part(
            "ppt/slideMasters/slideMaster1.xml",
            format!(
                "<p:sldMaster {NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val=\"FFFFFF\"/></a:solidFill>\
                 <a:effectLst/></p:bgPr></p:bg><p:spTree>{TREE}</p:spTree></p:cSld>{CLR_MAP}\
                 <p:sldLayoutIdLst><p:sldLayoutId id=\"2147483649\" r:id=\"rId1\"/></p:sldLayoutIdLst></p:sldMaster>"
            ),
        ),
        relationships(
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
            &[
                (
                    "rId1".to_owned(),
                    "slideLayout",
                    "../slideLayouts/slideLayout1.xml".to_owned(),
                ),
                ("rId2".to_owned(), "theme", "../theme/theme1.xml".to_owned()),
            ],
        ),
        part(
            "ppt/slideLayouts/slideLayout1.xml",
            format!(
                "<p:sldLayout {NS} type=\"blank\" preserve=\"1\"><p:cSld name=\"Blank\"><p:spTree>{TREE}</p:spTree></p:cSld>\
                 <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"
            ),
        ),
        relationships(
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            &[(
                "rId1".to_owned(),
                "slideMaster",
                "../slideMasters/slideMaster1.xml".to_owned(),
            )],
        ),
        part("ppt/theme/theme1.xml", theme()),
    ];
    files.extend(parts);
    pack(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_slide_is_its_visible_text_and_nothing_of_its_code() {
        let html = "<html><head><title>no</title><style>p{}</style></head><body>\
                    <h1>Q3 &amp; Q4</h1><script>alert(1)</script><ul><li>one</li><li>two</li></ul>\
                    <!-- hidden --><p>a  b</p></body></html>";
        assert_eq!(
            slide_lines(html),
            ["Q3 & Q4", "\u{2022} one", "\u{2022} two", "a b"]
        );
    }
}
