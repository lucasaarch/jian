//! What a value looks like, in a few words: what the model needs to write the next expression
//! without reading the value.

use std::fmt::Write as _;

use super::value::Val;

/// How deep a shape goes, and how many fields of one object it names.
const DEPTH: u32 = 4;
const FIELDS: usize = 24;
/// The start of a text that a shape shows.
const START: usize = 60;

/// The fields of a value, as they end an error.
pub(crate) fn keys(value: &Val) -> String {
    match value {
        Val::Map(map) => {
            let names: Vec<&str> = map.entries.keys().take(FIELDS).map(|k| &**k).collect();
            format!("; it has {}", names.join(", "))
        }
        Val::List(list) => match list.items.first() {
            Some(first @ Val::Map(_)) => format!(
                "; it is a list of {}, whose first item{}",
                list.items.len(),
                keys(first).trim_start_matches("; it")
            ),
            _ => format!("; it is a list of {}", list.items.len()),
        },
        Val::Undef | Val::Null => String::new(),
        other => format!("; it is {}", other.kind()),
    }
}

/// The shape of `value` in about `room` bytes: field names, kinds, how many, and how texts begin.
pub(crate) fn shape(value: &Val, room: usize) -> String {
    let mut out = String::new();
    describe(value, DEPTH, room, &mut out);
    out
}

fn describe(value: &Val, depth: u32, room: usize, out: &mut String) {
    if out.len() >= room {
        out.push('…');
        return;
    }
    match value {
        Val::Undef | Val::Null => out.push_str("null"),
        Val::Bool(_) => out.push_str("boolean"),
        Val::Num(_) => out.push_str("number"),
        Val::Str(text) if text.len() <= START && !text.contains('\n') => {
            let _ = write!(out, "{text:?}");
        }
        Val::Str(text) => {
            let start: String = text.chars().take(START).collect();
            let _ = write!(out, "text of {} bytes, {start:?}…", text.len());
        }
        Val::List(list) => {
            let _ = write!(out, "[{} of ", list.items.len());
            match list.items.first() {
                Some(_) if depth == 0 => out.push('…'),
                Some(first) => describe(first, depth - 1, room, out),
                None => out.push_str("nothing"),
            }
            out.push(']');
        }
        Val::Map(_) if depth == 0 => out.push_str("{…}"),
        Val::Map(map) => {
            out.push('{');
            for (at, (key, value)) in map.entries.iter().enumerate() {
                if at > 0 {
                    out.push_str(", ");
                }
                if at == FIELDS || out.len() >= room {
                    out.push('…');
                    break;
                }
                let key: String = key.chars().take(START).collect();
                out.push_str(&key);
                out.push_str(": ");
                describe(value, depth - 1, room, out);
            }
            out.push('}');
        }
    }
}
