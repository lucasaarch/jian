//! The spreadsheet: a sheet's CSV as an `xlsx`.

use std::fmt::Write as _;

use zip::result::ZipError;

use super::{OFFICE_REL, content_types, esc, joined, pack, part, relationships, root_rels};

/// Excel's own limits: a sheet has at most this many columns and rows.
const MAX_COLUMNS: usize = 16_384;
const MAX_ROWS: usize = 1_048_576;

/// The rows of a CSV: quoted fields may hold commas, quotes (doubled) and line breaks. The line
/// break at the very end ends a row and does not start another.
fn csv_rows(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let (mut quoted, mut open) = (false, false);
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match (c, quoted) {
            ('"', true) if chars.peek() == Some(&'"') => {
                chars.next();
                field.push('"');
            }
            ('"', true) => quoted = false,
            ('"', false) if field.is_empty() => {
                quoted = true;
                open = true;
            }
            (',', false) => {
                row.push(std::mem::take(&mut field));
                open = true;
            }
            ('\r', false) if chars.peek() == Some(&'\n') => {}
            ('\n' | '\r', false) => {
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
                open = false;
            }
            (c, _) => {
                field.push(c);
                open = true;
            }
        }
    }
    if open || !field.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows
}

/// `0` is `A`, `26` is `AA`.
fn column_name(mut index: usize) -> String {
    let mut name = Vec::new();
    loop {
        name.push(b'A' + (index % 26) as u8);
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    name.reverse();
    String::from_utf8_lossy(&name).into_owned()
}

/// Whether Excel should hold `text` as a number: plain decimal syntax, and not something like a
/// code or a phone number that a number would change (`007` would lose its zeros).
fn is_number(text: &str) -> bool {
    let plain = text.strip_prefix('-').unwrap_or(text);
    let zeros = plain.len() > 1 && plain.starts_with('0') && !plain.starts_with("0.");
    text.chars()
        .all(|c| c.is_ascii_digit() || matches!(c, '.' | '-' | 'e' | 'E'))
        && !zeros
        && text.parse::<f64>().is_ok_and(f64::is_finite)
}

/// Excel's names for a sheet: at most 31 characters, none of `[]:*?/\`, not edged by `'`.
fn sheet_name(title: &str) -> String {
    let name: String = title
        .chars()
        .map(|c| {
            if "[]:*?/\\".contains(c) || c.is_control() {
                ' '
            } else {
                c
            }
        })
        .collect();
    let name: String = name.trim().trim_matches('\'').chars().take(31).collect();
    let name = name.trim().to_owned();
    if name.is_empty() {
        "Sheet1".to_owned()
    } else {
        name
    }
}

/// A sheet's CSV as an Excel file. A cell that starts with `=` stays a formula.
pub(crate) fn xlsx(title: &str, csv: &str) -> Result<Vec<u8>, ZipError> {
    let rows = csv_rows(csv);
    let mut widths: Vec<usize> = Vec::new();
    let mut data = String::new();
    for (r, row) in rows.iter().take(MAX_ROWS).enumerate() {
        let mut cells = String::new();
        for (c, text) in row.iter().take(MAX_COLUMNS).enumerate() {
            if text.is_empty() {
                continue;
            }
            let at = format!("{}{}", column_name(c), r + 1);
            let cell = if let Some(formula) = text.strip_prefix('=').filter(|f| !f.is_empty()) {
                format!("<c r=\"{at}\"><f>{}</f></c>", esc(formula))
            } else if is_number(text.trim()) {
                format!("<c r=\"{at}\"><v>{}</v></c>", text.trim())
            } else {
                format!(
                    "<c r=\"{at}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
                    esc(text)
                )
            };
            cells.push_str(&cell);
            if widths.len() <= c {
                widths.resize(c + 1, 0);
            }
            widths[c] = widths[c].max(text.chars().count().min(50));
        }
        let _ = write!(data, "<row r=\"{}\">{cells}</row>", r + 1);
    }
    let cols = joined(
        widths.iter().enumerate().filter(|(_, width)| **width > 0),
        |out, (c, width)| {
            let n = c + 1;
            let _ = write!(
                out,
                "<col min=\"{n}\" max=\"{n}\" width=\"{}\" customWidth=\"1\"/>",
                (width + 2).max(10)
            );
        },
    );
    let cols = if cols.is_empty() {
        cols
    } else {
        format!("<cols>{cols}</cols>")
    };
    let main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    pack(vec![
        content_types(
            "",
            &[
                (
                    "xl/workbook.xml".to_owned(),
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
                ),
                (
                    "xl/worksheets/sheet1.xml".to_owned(),
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
                ),
            ],
        ),
        root_rels("xl/workbook.xml"),
        part(
            "xl/workbook.xml",
            format!(
                "<workbook xmlns=\"{main}\" xmlns:r=\"{OFFICE_REL}\">\
                 <sheets><sheet name=\"{}\" sheetId=\"1\" r:id=\"rId1\"/></sheets>\
                 <calcPr fullCalcOnLoad=\"1\"/></workbook>",
                esc(&sheet_name(title))
            ),
        ),
        relationships(
            "xl/_rels/workbook.xml.rels",
            &[(
                "rId1".to_owned(),
                "worksheet",
                "worksheets/sheet1.xml".to_owned(),
            )],
        ),
        part(
            "xl/worksheets/sheet1.xml",
            format!("<worksheet xmlns=\"{main}\">{cols}<sheetData>{data}</sheetData></worksheet>"),
        ),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_keeps_quoted_commas_quotes_and_breaks() {
        let rows = csv_rows("a,\"b,\"\"c\"\"\"\r\n\"line\nbreak\",=SUM(A1:A2)\n");
        assert_eq!(
            rows,
            vec![
                vec!["a".to_owned(), "b,\"c\"".to_owned()],
                vec!["line\nbreak".to_owned(), "=SUM(A1:A2)".to_owned()],
            ]
        );
        assert_eq!(csv_rows(""), Vec::<Vec<String>>::new());
        assert_eq!(column_name(26), "AA");
    }
}
