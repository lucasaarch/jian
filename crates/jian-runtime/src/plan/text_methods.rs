//! The methods of a text. Places in it are counted in characters.

use std::sync::Arc;

use super::eval::Eval;
use super::expr::{Arg, Expr, Kind, Pattern};
use super::list_methods::{NAMES as LIST, span};
use super::methods::matchable;
use super::value::Val;
use super::{Result, wrong};

/// What an unknown method is answered with.
const NAMES: &str = "includes, startsWith, endsWith, indexOf, slice, split, trim, toLowerCase, \
     toUpperCase, replace, replaceAll, match, padStart, padEnd, repeat, concat, at, charAt";

/// What a text has and a list too.
const SHARED: [&str; 5] = ["includes", "indexOf", "slice", "concat", "at"];

pub(crate) fn call(
    eval: &mut Eval<'_>,
    of: &Expr,
    text: &Arc<str>,
    name: &str,
    args: &[Arg],
) -> Result<Val> {
    if let Some(Arg::Value(Expr {
        kind: Kind::Pattern(pattern),
        ..
    })) = args.first()
    {
        return with_pattern(eval, text, name, &pattern.clone(), &args[1..]);
    }
    if LIST.contains(&name) && !SHARED.contains(&name) {
        return wrong(format!(
            "`{}` is text and has no `.{name}`: use .split('\\n') for its lines, or JSON.parse",
            of.path()
        ));
    }
    let given = eval.values(name, args)?;
    let first = given.first().cloned().unwrap_or(Val::Undef);
    // Everything below reads the text once at most, beside what it makes.
    eval.meter.tick(text.len() as u64 / 64 + 1)?;
    match name {
        "includes" | "startsWith" | "endsWith" | "indexOf" => {
            let part = eval.text_of(&first)?;
            Ok(match name {
                "includes" => Val::Bool(text.contains(&*part)),
                "startsWith" => Val::Bool(text.starts_with(&*part)),
                "endsWith" => Val::Bool(text.ends_with(&*part)),
                _ => text
                    .find(&*part)
                    .map_or(Val::num(-1.0), |at| Val::count(text[..at].chars().count())),
            })
        }
        "trim" => eval.meter.text(text.trim()),
        "trimStart" => eval.meter.text(text.trim_start()),
        "trimEnd" => eval.meter.text(text.trim_end()),
        // A character's other case can take up to three times its bytes.
        "toLowerCase" => {
            eval.meter.ask_text(text.len())?;
            eval.meter.alloc(2 * text.len() as u64)?;
            eval.meter.text(&text.to_lowercase())
        }
        "toUpperCase" => {
            eval.meter.ask_text(text.len())?;
            eval.meter.alloc(2 * text.len() as u64)?;
            eval.meter.text(&text.to_uppercase())
        }
        "slice" | "substring" | "substr" => {
            let (from, to) = span(text.chars().count(), &first, given.get(1));
            let part = cut(text, from, to);
            eval.meter.text(part)
        }
        "at" | "charAt" => {
            let at = first.number().unwrap_or(0.0);
            let len = text.chars().count();
            let at = if at < 0.0 { at + len as f64 } else { at };
            if at < 0.0 || at as usize >= len {
                return Ok(Val::Undef);
            }
            eval.meter.text(cut(text, at as usize, at as usize + 1))
        }
        "split" => {
            let limit = given.get(1).and_then(Val::number).unwrap_or(f64::MAX) as usize;
            match &first {
                Val::Undef => eval.meter.list(vec![Val::Str(text.clone())]),
                between => {
                    let between = eval.text_of(between)?;
                    if between.is_empty() {
                        let mut buffer = [0; 4];
                        let mut out = Vec::new();
                        for c in text.chars().take(limit) {
                            eval.room(out.len() + 1, 1)?;
                            out.push(eval.meter.text(c.encode_utf8(&mut buffer))?);
                        }
                        eval.meter.list(out)
                    } else {
                        pieces(eval, text.split(&*between).take(limit))
                    }
                }
            }
        }
        "replace" | "replaceAll" => {
            if matches!(args.get(1), Some(Arg::Func(_))) {
                return wrong("replace takes a text, not a function");
            }
            let part = eval.text_of(&first)?;
            let with = eval.text_of(given.get(1).unwrap_or(&Val::Undef))?;
            let most = if name == "replace" { 1 } else { usize::MAX };
            let times = text.matches(&*part).take(most).count();
            eval.meter
                .ask_text(text.len().saturating_add(times.saturating_mul(with.len())))?;
            eval.meter.text(&text.replacen(&*part, &with, most))
        }
        "repeat" => {
            let times = first.number().unwrap_or(0.0).max(0.0) as usize;
            eval.meter.ask_text(text.len().saturating_mul(times))?;
            eval.meter.text(&text.repeat(times))
        }
        "padStart" | "padEnd" => {
            let least = first.number().unwrap_or(0.0).max(0.0) as usize;
            let with = match given.get(1) {
                Some(with) => eval.text_of(with)?,
                None => " ".into(),
            };
            let missing = least.saturating_sub(text.chars().count());
            eval.meter.ask_text(missing.saturating_mul(4))?;
            let filling: String = with.chars().cycle().take(missing).collect();
            eval.meter.text(&if name == "padStart" {
                format!("{filling}{text}")
            } else {
                format!("{text}{filling}")
            })
        }
        "concat" => {
            let mut out = text.to_string();
            for value in &given {
                let more = eval.text_of(value)?;
                eval.meter.ask_text(out.len() + more.len())?;
                out.push_str(&more);
            }
            eval.meter.text(&out)
        }
        "toString" => Ok(Val::Str(text.clone())),
        "localeCompare" => {
            let other = eval.text_of(&first)?;
            let folded = text.to_lowercase().cmp(&other.to_lowercase());
            Ok(Val::num(f64::from(folded.then(text.cmp(&other)) as i8)))
        }
        "match" | "search" | "matchAll" => {
            wrong(format!("`.{name}` takes a regular expression: /…/"))
        }
        _ => wrong(format!("a text has no `.{name}`; it has {NAMES}")),
    }
}

fn cut(text: &str, from: usize, to: usize) -> &str {
    let place = |at: usize| text.char_indices().nth(at).map_or(text.len(), |(i, _)| i);
    let (from, to) = (place(from), place(to));
    &text[from..to.max(from)]
}

fn pieces<'t>(eval: &mut Eval<'_>, parts: impl Iterator<Item = &'t str>) -> Result<Val> {
    let mut out = Vec::new();
    for part in parts {
        // Finding the next piece can read all of what is left, so the clock is looked at each time.
        eval.meter.look()?;
        eval.room(out.len() + 1, 1)?;
        out.push(eval.meter.text(part)?);
    }
    eval.meter.list(out)
}

/// A match and its groups, or `null`.
pub(crate) fn groups(eval: &mut Eval<'_>, pattern: &Pattern, text: &str) -> Result<Val> {
    let Some(found) = pattern.regex.captures(text) else {
        return Ok(Val::Null);
    };
    let mut out = Vec::new();
    for group in found.iter() {
        out.push(match group {
            Some(group) => eval.meter.text(group.as_str())?,
            None => Val::Undef,
        });
    }
    eval.meter.list(out)
}

fn with_pattern(
    eval: &mut Eval<'_>,
    text: &Arc<str>,
    name: &str,
    pattern: &Pattern,
    rest: &[Arg],
) -> Result<Val> {
    if rest.iter().any(|arg| matches!(arg, Arg::Func(_))) {
        return wrong(format!("`.{name}` takes a text, not a function"));
    }
    let given = eval.values(name, rest)?;
    matchable(eval, text)?;
    match name {
        "match" if pattern.global => {
            let Val::List(found) = pieces(eval, pattern.regex.find_iter(text).map(|m| m.as_str()))?
            else {
                return Ok(Val::Null);
            };
            Ok(if found.items.is_empty() {
                Val::Null
            } else {
                Val::List(found)
            })
        }
        "match" => groups(eval, pattern, text),
        "matchAll" => {
            let mut out = Vec::new();
            for found in pattern.regex.captures_iter(text) {
                eval.meter.look()?;
                let mut one = Vec::new();
                for group in found.iter() {
                    one.push(match group {
                        Some(group) => eval.meter.text(group.as_str())?,
                        None => Val::Undef,
                    });
                }
                out.push(eval.meter.list(one)?);
            }
            eval.meter.list(out)
        }
        "split" => pieces(eval, pattern.regex.split(text)),
        "search" => Ok(pattern.regex.find(text).map_or(Val::num(-1.0), |found| {
            Val::count(text[..found.start()].chars().count())
        })),
        "replace" | "replaceAll" => {
            let with = eval.text_of(given.first().unwrap_or(&Val::Undef))?;
            let most = if pattern.global { usize::MAX } else { 1 };
            let mut out = String::new();
            let mut at = 0;
            for found in pattern.regex.captures_iter(text).take(most) {
                eval.meter.look()?;
                let Some(whole) = found.get(0) else { break };
                let with = filled(eval, &with, &found)?;
                let more = whole.start() - at + with.len();
                eval.meter.ask_text(out.len() + more)?;
                out.push_str(&text[at..whole.start()]);
                out.push_str(&with);
                at = whole.end();
            }
            out.push_str(&text[at..]);
            eval.meter.text(&out)
        }
        _ => wrong(format!("`.{name}` takes no regular expression")),
    }
}

/// The replacement with `$1` to `$9` and `$&` put in.
fn filled(eval: &mut Eval<'_>, with: &str, found: &regex::Captures<'_>) -> Result<String> {
    let mut out = String::new();
    let mut chars = with.chars().peekable();
    while let Some(c) = chars.next() {
        let group = match (c, chars.peek()) {
            ('$', Some('&')) => found.get(0),
            ('$', Some(digit)) if digit.is_ascii_digit() && *digit != '0' => {
                found.get(*digit as usize - '0' as usize)
            }
            _ => {
                out.push(c);
                continue;
            }
        };
        chars.next();
        let part = group.map_or("", |group| group.as_str());
        eval.meter.ask_text(out.len() + part.len())?;
        out.push_str(part);
    }
    eval.meter.tick(with.len() as u64 / 16 + 1)?;
    Ok(out)
}
