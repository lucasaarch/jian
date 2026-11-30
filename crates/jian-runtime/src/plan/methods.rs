//! What an expression can call: the methods of a value, sent to where each kind has them, and the
//! functions of the language's own.

use std::collections::BTreeMap;
use std::sync::Arc;

use super::eval::Eval;
use super::expr::{Arg, Expr, Func, Kind, Pattern};
use super::meter::TEXT_BYTES;
use super::shape::keys;
use super::value::Val;
use super::{PlanError, Result, list_methods, text_methods, wrong};

/// The longest text a regular expression is matched against. One that cannot backtrack still costs
/// its size for each character, and between two matches is the only place to look at the clock.
const MATCHED: usize = 16 * 1024;

pub(crate) fn of_value(
    eval: &mut Eval<'_>,
    of: &Expr,
    value: &Val,
    name: &str,
    args: &[Arg],
) -> Result<Val> {
    match value {
        Val::List(list) => list_methods::call(eval, list, name, args),
        Val::Str(text) => text_methods::call(eval, of, text, name, args),
        Val::Num(_) | Val::Bool(_) if name == "toString" => {
            let text = eval.text_of(value)?;
            eval.meter.text(&text)
        }
        Val::Num(number) if name == "toFixed" => {
            let digits = eval.values(name, args)?;
            let digits = digits.first().and_then(Val::number).unwrap_or(0.0);
            let number = number.as_f64().unwrap_or(0.0);
            eval.meter
                .text(&format!("{number:.*}", digits.clamp(0.0, 20.0) as usize))
        }
        Val::Map(_) if list_methods::NAMES.contains(&name) => wrong(format!(
            "`{}` is an object and has no `.{name}`{}; use its list, or Object.values",
            of.path(),
            keys(value)
        )),
        _ => wrong(format!(
            "`{}` is {} and has no `.{name}`",
            of.path(),
            value.kind()
        )),
    }
}

/// Whether a text may be matched now, and what it costs.
pub(crate) fn matchable(eval: &mut Eval<'_>, text: &str) -> Result<()> {
    if text.len() > MATCHED {
        return wrong(
            "a regular expression reads at most 16 KiB of text at once: split the text into lines \
             first, or use .includes",
        );
    }
    eval.meter.tick(text.len() as u64 / 4 + 8)?;
    eval.meter.look()
}

pub(crate) fn of_pattern(
    eval: &mut Eval<'_>,
    pattern: &Pattern,
    name: &str,
    args: &[Arg],
) -> Result<Val> {
    let given = eval.values(name, args)?;
    let first = given.first().cloned().unwrap_or(Val::Undef);
    let text = eval.text_of(&first)?;
    matchable(eval, &text)?;
    match name {
        "test" => Ok(Val::Bool(pattern.regex.is_match(&text))),
        "exec" => text_methods::groups(eval, pattern, &text),
        _ => wrong(format!(
            "a regular expression has no `.{name}`: use .test or .exec"
        )),
    }
}

/// `String(x)`, `Number(x)` and the like, also as the function of a method: `list.map(Number)`.
pub(crate) fn convert(eval: &mut Eval<'_>, name: &str, value: &Val) -> Result<Val> {
    Ok(match name {
        "String" => {
            let text = eval.text_of(value)?;
            eval.meter.text(&text)?
        }
        "Boolean" => Val::Bool(value.truthy()),
        "Number" => value.number().map_or(Val::Null, Val::num),
        _ => {
            let text = eval.text_of(value)?;
            let whole = name == "parseInt" || name == "Number.parseInt";
            let end = text
                .trim_start()
                .char_indices()
                .take(400)
                .find(|(at, c)| {
                    !(c.is_ascii_digit()
                        || (*at == 0 && "+-".contains(*c))
                        || (!whole && *c == '.'))
                })
                .map_or(text.trim_start().len().min(400), |(at, _)| at);
            let number = text.trim_start().get(..end).unwrap_or_default();
            number.parse::<f64>().map_or(Val::Null, Val::num)
        }
    })
}

pub(crate) fn builtin(eval: &mut Eval<'_>, name: &str, args: &[Arg]) -> Result<Val> {
    if matches!(name, "Object.groupBy" | "Map.groupBy" | "Array.from") && args.len() > 1 {
        return with_function(eval, name, args);
    }
    let given = eval.values(name, args)?;
    let first = given.first().cloned().unwrap_or(Val::Undef);
    match name {
        "Number" | "String" | "Boolean" | "parseInt" | "parseFloat" | "Number.parseInt"
        | "Number.parseFloat" => convert(eval, name, &first),
        "Array.isArray" => Ok(Val::Bool(matches!(first, Val::List(_)))),
        "Array.from" | "Set" => match &first {
            Val::List(list) if name == "Set" => list_methods::unique(eval, &list.items),
            Val::List(_) => Ok(first),
            other if other.is_missing() => eval.meter.list(Vec::new()),
            other => wrong(format!("{} is not a list{}", other.kind(), keys(other))),
        },
        "Number.isInteger" => Ok(Val::Bool(
            matches!(&first, Val::Num(n) if n.is_i64() || n.is_u64()),
        )),
        "JSON.stringify" => {
            let text = match &first {
                Val::Str(text) => {
                    eval.meter.ask_text(text.len())?;
                    Arc::from(first.json().to_string())
                }
                other => eval.text_of(other)?,
            };
            eval.meter.text(&text)
        }
        "JSON.parse" => {
            let text = eval.text_of(&first)?;
            if text.len() > TEXT_BYTES {
                return Err(PlanError::Budget("1 MiB in one text"));
            }
            // Every value of it is at least a byte of it; the list that holds it is asked for too.
            eval.meter.alloc(text.len() as u64 * 4)?;
            match serde_json::from_str(&text) {
                Ok(json) => Val::from_json(json),
                Err(_) => wrong("JSON.parse was given text that is not JSON"),
            }
        }
        _ => match (name.strip_prefix("Math."), name.strip_prefix("Object.")) {
            (Some(function), _) => math(eval, function, &given),
            (_, Some(function)) => object(eval, function, &first, &given),
            _ => wrong(format!("there is no `{name}`")),
        },
    }
}

fn math(eval: &mut Eval<'_>, name: &str, given: &[Val]) -> Result<Val> {
    eval.meter.tick(given.len() as u64)?;
    let numbers: Option<Vec<f64>> = given.iter().map(Val::number).collect();
    let Some(numbers) = numbers else {
        return Ok(Val::Null);
    };
    let one = numbers.first().copied().unwrap_or(0.0);
    Ok(Val::num(match name {
        "max" => numbers.iter().copied().fold(f64::NEG_INFINITY, f64::max),
        "min" => numbers.iter().copied().fold(f64::INFINITY, f64::min),
        "round" => (one + 0.5).floor(),
        "floor" => one.floor(),
        "ceil" => one.ceil(),
        "trunc" => one.trunc(),
        "abs" => one.abs(),
        "sqrt" => one.sqrt(),
        "pow" => one.powf(numbers.get(1).copied().unwrap_or(1.0)),
        _ => {
            return wrong(format!(
                "there is no `Math.{name}`: max, min, round, floor, ceil, trunc, abs, sqrt, pow"
            ));
        }
    }))
}

fn object(eval: &mut Eval<'_>, name: &str, first: &Val, given: &[Val]) -> Result<Val> {
    if name == "fromEntries" {
        let Val::List(pairs) = first else {
            return wrong("Object.fromEntries takes a list of [key, value]");
        };
        let mut map = BTreeMap::new();
        for pair in &pairs.items {
            eval.meter.tick(1)?;
            let Val::List(pair) = pair else {
                return wrong("Object.fromEntries takes a list of [key, value]");
            };
            let key = pair.items.first().cloned().unwrap_or(Val::Undef);
            let key = eval.text_of(&key)?;
            map.insert(key, pair.items.get(1).cloned().unwrap_or(Val::Undef));
        }
        return eval.meter.map(map);
    }
    if name == "assign" {
        let mut map = BTreeMap::new();
        for value in given {
            if let Val::Map(more) = value {
                eval.room(map.len() + more.entries.len(), more.entries.len())?;
                map.extend(more.entries.iter().map(|(k, v)| (k.clone(), v.clone())));
            }
        }
        return eval.meter.map(map);
    }
    let Val::Map(map) = first else {
        return wrong(format!(
            "Object.{name} takes an object, and was given {}{}",
            first.kind(),
            keys(first)
        ));
    };
    eval.meter.ask_items(map.entries.len())?;
    let mut items = Vec::with_capacity(map.entries.len());
    for (key, value) in &map.entries {
        items.push(match name {
            "keys" => Val::Str(key.clone()),
            "values" => value.clone(),
            "entries" => eval
                .meter
                .list(vec![Val::Str(key.clone()), value.clone()])?,
            _ => {
                return wrong(format!(
                    "there is no `Object.{name}`: keys, values, entries, fromEntries, assign, \
                     groupBy"
                ));
            }
        });
    }
    eval.meter.list(items)
}

fn with_function(eval: &mut Eval<'_>, name: &str, args: &[Arg]) -> Result<Val> {
    let (Some(Arg::Value(list)), Some(Arg::Func(func))) = (args.first(), args.get(1)) else {
        return wrong(format!("{name} takes a list and a function"));
    };
    if name == "Array.from" {
        let path = list.path();
        let items = match &list.kind {
            // `Array.from({length: n}, …)` counts; a list is gone over.
            Kind::Map(_) => match eval.eval(list)? {
                Val::Map(map) => {
                    let length = map.entries.get("length").and_then(Val::number);
                    let length = length.unwrap_or(0.0).clamp(0.0, 1e9) as usize;
                    eval.meter.ask_items(length)?;
                    vec![Val::Undef; length]
                }
                _ => return wrong(format!("`{path}` is not a list")),
            },
            _ => eval.listed(list)?,
        };
        return list_methods::mapped(eval, &items, func);
    }
    let items = eval.listed(list)?;
    grouped(eval, &items, func)
}

fn grouped(eval: &mut Eval<'_>, items: &[Val], func: &Func) -> Result<Val> {
    let mut groups: BTreeMap<Arc<str>, Vec<Val>> = BTreeMap::new();
    for (at, item) in items.iter().enumerate() {
        let key = eval.run(func, &[item.clone(), Val::count(at)])?;
        let key = eval.text_of(&key)?;
        eval.meter.alloc(key.len() as u64)?;
        groups.entry(key).or_default().push(item.clone());
    }
    let mut map = BTreeMap::new();
    for (key, items) in groups {
        map.insert(key, eval.meter.list(items)?);
    }
    eval.meter.map(map)
}
