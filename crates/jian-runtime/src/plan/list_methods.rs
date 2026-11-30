//! The methods of a list. Each gives a new one: a list is never changed.

use std::cmp::Ordering;
use std::collections::BTreeSet;

use super::eval::Eval;
use super::expr::{Arg, Func};
use super::value::{List, Val};
use super::{Result, wrong};

pub(crate) const NAMES: [&str; 23] = [
    "map",
    "filter",
    "find",
    "findIndex",
    "some",
    "every",
    "reduce",
    "flatMap",
    "forEach",
    "sort",
    "toSorted",
    "reverse",
    "toReversed",
    "slice",
    "concat",
    "flat",
    "join",
    "includes",
    "indexOf",
    "at",
    "keys",
    "entries",
    "push",
];

pub(crate) fn call(eval: &mut Eval<'_>, list: &List, name: &str, args: &[Arg]) -> Result<Val> {
    let items = &list.items;
    if let Some(Arg::Func(func)) = args.first() {
        return with_function(eval, items, name, func, args);
    }
    let given = eval.values(name, args)?;
    let first = given.first().cloned().unwrap_or(Val::Undef);
    match name {
        "sort" | "toSorted" => sorted(eval, items, &mut |_, a, b| Ok(natural(a, b))),
        "reverse" | "toReversed" => {
            eval.meter.ask_items(items.len())?;
            eval.meter.list(items.iter().rev().cloned().collect())
        }
        "slice" => {
            let (from, to) = span(items.len(), &first, given.get(1));
            eval.meter.ask_items(to - from)?;
            eval.meter.list(items[from..to].to_vec())
        }
        "concat" => {
            let mut out = Vec::new();
            for value in std::iter::once(None).chain(given.iter().map(Some)) {
                let more = match value {
                    None => items,
                    Some(Val::List(list)) => &list.items,
                    Some(one) => std::slice::from_ref(one),
                };
                eval.room(out.len() + more.len(), more.len())?;
                out.extend_from_slice(more);
            }
            eval.meter.list(out)
        }
        "flat" => {
            let deep = first.number().unwrap_or(1.0).clamp(0.0, 8.0) as u32;
            let mut out = Vec::new();
            flatten(eval, items, deep, &mut out)?;
            eval.meter.list(out)
        }
        "join" => {
            let between = match &first {
                Val::Undef => ",".into(),
                other => eval.text_of(other)?,
            };
            let mut out = String::new();
            for (at, item) in items.iter().enumerate() {
                let text = match item {
                    item if item.is_missing() => "".into(),
                    item => eval.text_of(item)?,
                };
                eval.meter.tick(1)?;
                eval.meter.alloc((text.len() + between.len()) as u64)?;
                if out.len() + text.len() + between.len() > super::meter::TEXT_BYTES {
                    return Err(super::PlanError::Budget("1 MiB in one text"));
                }
                if at > 0 {
                    out.push_str(&between);
                }
                out.push_str(&text);
            }
            eval.meter.text(&out)
        }
        "includes" | "has" => Ok(Val::Bool(position(eval, items, &first)?.is_some())),
        "indexOf" => Ok(position(eval, items, &first)?.map_or(Val::num(-1.0), Val::count)),
        "at" => {
            let at = first.number().unwrap_or(0.0);
            let at = if at < 0.0 {
                at + items.len() as f64
            } else {
                at
            };
            Ok(if at < 0.0 {
                Val::Undef
            } else {
                items.get(at as usize).cloned().unwrap_or(Val::Undef)
            })
        }
        "entries" | "keys" => {
            eval.meter.ask_items(items.len())?;
            let mut out = Vec::with_capacity(items.len());
            for (at, item) in items.iter().enumerate() {
                out.push(match name {
                    "keys" => Val::count(at),
                    _ => eval.meter.list(vec![Val::count(at), item.clone()])?,
                });
            }
            eval.meter.list(out)
        }
        "values" => eval.meter.list(items.clone()),
        "push" | "pop" | "shift" | "unshift" | "splice" => wrong(format!(
            "a list cannot be changed with `.{name}`: make a new one, such as [...list, x] or \
             list.slice(1)"
        )),
        _ if NAMES.contains(&name) => wrong(format!("`.{name}` takes a function: x => …")),
        _ => wrong(format!(
            "a list has no `.{name}`; it has {}",
            NAMES[..22].join(", ")
        )),
    }
}

fn with_function(
    eval: &mut Eval<'_>,
    items: &[Val],
    name: &str,
    func: &Func,
    args: &[Arg],
) -> Result<Val> {
    match name {
        "map" => mapped(eval, items, func),
        "flatMap" => {
            let Val::List(made) = mapped(eval, items, func)? else {
                return Ok(Val::Undef);
            };
            let mut out = Vec::new();
            flatten(eval, &made.items, 1, &mut out)?;
            eval.meter.list(out)
        }
        "filter" => {
            let mut out = Vec::new();
            for (at, item) in items.iter().enumerate() {
                if eval.run(func, &[item.clone(), Val::count(at)])?.truthy() {
                    out.push(item.clone());
                }
            }
            eval.meter.list(out)
        }
        "find" | "findIndex" | "findLast" | "some" | "every" => {
            let found = found(eval, items, name, func)?;
            Ok(match name {
                "find" | "findLast" => found.map_or(Val::Undef, |at| items[at].clone()),
                "findIndex" => found.map_or(Val::num(-1.0), Val::count),
                "some" => Val::Bool(found.is_some()),
                _ => Val::Bool(found.is_none()),
            })
        }
        "reduce" => {
            let rest = eval.values(name, &args[1..])?;
            let mut items = items.iter().enumerate();
            let start = match rest.first() {
                Some(start) => Some(start.clone()),
                None => items.next().map(|(_, first)| first.clone()),
            };
            let Some(mut so_far) = start else {
                return wrong("reduce of an empty list needs a start: reduce((sum, x) => …, 0)");
            };
            for (at, item) in items {
                so_far = eval.run(func, &[so_far, item.clone(), Val::count(at)])?;
            }
            Ok(so_far)
        }
        "sort" | "toSorted" => sorted(eval, items, &mut |eval, a, b| {
            let order = eval.run(func, &[a.clone(), b.clone()])?;
            let order = order.number().unwrap_or(0.0);
            Ok(order.partial_cmp(&0.0).unwrap_or(Ordering::Equal))
        }),
        "forEach" => wrong("`.forEach` gives nothing back: use .map, or a step with `each`"),
        _ => wrong(format!("`.{name}` takes no function")),
    }
}

/// Where the function first says yes; for `every`, where it first says no.
fn found(eval: &mut Eval<'_>, items: &[Val], name: &str, func: &Func) -> Result<Option<usize>> {
    let look = |eval: &mut Eval<'_>, at: usize| -> Result<bool> {
        let says = eval.run(func, &[items[at].clone(), Val::count(at)])?;
        Ok(says.truthy() != (name == "every"))
    };
    if name == "findLast" {
        for at in (0..items.len()).rev() {
            if look(eval, at)? {
                return Ok(Some(at));
            }
        }
        return Ok(None);
    }
    for at in 0..items.len() {
        if look(eval, at)? {
            return Ok(Some(at));
        }
    }
    Ok(None)
}

pub(crate) fn mapped(eval: &mut Eval<'_>, items: &[Val], func: &Func) -> Result<Val> {
    eval.meter.ask_items(items.len())?;
    let mut out = Vec::with_capacity(items.len());
    for (at, item) in items.iter().enumerate() {
        out.push(eval.run(func, &[item.clone(), Val::count(at)])?);
    }
    eval.meter.list(out)
}

fn flatten(eval: &mut Eval<'_>, items: &[Val], deep: u32, out: &mut Vec<Val>) -> Result<()> {
    for item in items {
        match item {
            Val::List(list) if deep > 0 => flatten(eval, &list.items, deep - 1, out)?,
            other => {
                eval.room(out.len() + 1, 1)?;
                out.push(other.clone());
            }
        }
        eval.meter.tick(1)?;
    }
    Ok(())
}

fn position(eval: &mut Eval<'_>, items: &[Val], value: &Val) -> Result<Option<usize>> {
    let each = 1 + match value {
        Val::Str(text) => text.len() as u64 / 64,
        _ => 0,
    };
    for (at, item) in items.iter().enumerate() {
        eval.meter.tick(each)?;
        if item.same(value) {
            return Ok(Some(at));
        }
    }
    Ok(None)
}

/// What a list holds once. Text and numbers are told apart by what they say, as they are in a set.
pub(crate) fn unique(eval: &mut Eval<'_>, items: &[Val]) -> Result<Val> {
    let mut seen: BTreeSet<(bool, std::sync::Arc<str>)> = BTreeSet::new();
    let mut out: Vec<Val> = Vec::new();
    for item in items {
        eval.meter.tick(1)?;
        if matches!(item, Val::List(_) | Val::Map(_)) {
            out.push(item.clone());
            continue;
        }
        let text = eval.text_of(item)?;
        eval.meter.tick(text.len() as u64 / 8)?;
        if seen.insert((matches!(item, Val::Str(_)), text)) {
            out.push(item.clone());
        }
    }
    eval.meter.list(out)
}

/// Where a slice begins and ends, a negative end counted from the last.
pub(crate) fn span(len: usize, from: &Val, to: Option<&Val>) -> (usize, usize) {
    let place = |value: Option<f64>, missing: usize| match value {
        None => missing,
        Some(at) if at < 0.0 => (at + len as f64).max(0.0) as usize,
        Some(at) => (at as usize).min(len),
    };
    let from = place(from.number(), 0);
    let to = place(to.and_then(Val::number), len);
    (from, to.max(from))
}

/// Text in its order, numbers in theirs: `JavaScript` would sort 10 before 9, which nobody who
/// sorts a list of numbers without saying how has meant.
fn natural(a: &Val, b: &Val) -> Ordering {
    a.order(b).unwrap_or(Ordering::Equal)
}

type Compare<'c> = dyn FnMut(&mut Eval<'_>, &Val, &Val) -> Result<Ordering> + 'c;

/// A merge sort of our own: the standard one panics on an order that contradicts itself, and this
/// one is written by a model. It is stable, takes the same steps whatever it is told, and stops
/// where the budget does.
fn sorted(eval: &mut Eval<'_>, items: &[Val], compare: &mut Compare<'_>) -> Result<Val> {
    eval.meter.ask_items(items.len())?;
    let mut from = items.to_vec();
    let mut width = 1;
    while width < from.len() {
        eval.meter.ask_items(from.len())?;
        let mut to = Vec::with_capacity(from.len());
        for pair in from.chunks(2 * width) {
            let (mut left, mut right) = pair.split_at(width.min(pair.len()));
            while let (Some(a), Some(b)) = (left.first(), right.first()) {
                eval.meter.tick(1)?;
                if compare(eval, a, b)?.is_gt() {
                    to.push(b.clone());
                    right = &right[1..];
                } else {
                    to.push(a.clone());
                    left = &left[1..];
                }
            }
            to.extend_from_slice(left);
            to.extend_from_slice(right);
        }
        from = to;
        width *= 2;
    }
    eval.meter.list(from)
}
