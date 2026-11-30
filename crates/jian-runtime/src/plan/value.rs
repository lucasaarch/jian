//! The values a plan works with. They are `JavaScript`'s as far as JSON has them: a tool's result
//! is one, and so is everything an expression makes of it. None is ever changed, so they are
//! shared, not copied.
//!
//! A list and an object know how deep they go and how much they would be written out. Both are
//! found when they are made, from what their parts know: values that share parts can stand for far
//! more than they hold, and walking one to find out would already be the harm.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Number, Value};

use super::meter::{ITEMS, NODE};
use super::{PlanError, Result};

/// How deep values nest. They are dropped and written out by recursion, so this is what keeps a
/// value from overflowing the stack of the thread that lets go of it.
pub(crate) const MAX_DEPTH: u32 = 100;
/// The most values one result may hold.
pub(crate) const MAX_NODES: usize = 2 * ITEMS;

#[derive(Clone, Debug)]
pub(crate) enum Val {
    Undef,
    Null,
    Bool(bool),
    /// Kept as JSON had it: an id over 2^53 must come out as it went in.
    Num(Number),
    Str(Arc<str>),
    List(Arc<List>),
    Map(Arc<Map>),
}

#[derive(Debug)]
pub(crate) struct List {
    pub(crate) items: Vec<Val>,
    pub(crate) depth: u32,
    weight: u64,
}

#[derive(Debug)]
pub(crate) struct Map {
    pub(crate) entries: BTreeMap<Arc<str>, Val>,
    pub(crate) depth: u32,
    weight: u64,
}

impl List {
    pub(crate) fn new(items: Vec<Val>) -> Self {
        Self {
            depth: 1 + items.iter().map(Val::depth).max().unwrap_or(0),
            weight: items
                .iter()
                .fold(NODE, |sum, item| sum.saturating_add(item.weight())),
            items,
        }
    }
}

impl Map {
    pub(crate) fn new(entries: BTreeMap<Arc<str>, Val>) -> Self {
        Self {
            depth: 1 + entries.values().map(Val::depth).max().unwrap_or(0),
            weight: entries.iter().fold(NODE, |sum, (key, value)| {
                sum.saturating_add(key.len() as u64)
                    .saturating_add(value.weight())
            }),
            entries,
        }
    }
}

impl Val {
    pub(crate) fn text(text: &str) -> Self {
        Self::Str(Arc::from(text))
    }

    /// A number, or `null` where `JavaScript` has one JSON does not (`NaN`, infinity).
    #[allow(
        clippy::cast_possible_truncation,
        clippy::float_cmp,
        reason = "only a whole number that an i64 holds exactly is turned into one"
    )]
    pub(crate) fn num(number: f64) -> Self {
        if number == number.trunc() && number.abs() < 9_007_199_254_740_992.0 {
            return Self::Num(Number::from(number as i64));
        }
        Number::from_f64(number).map_or(Self::Null, Self::Num)
    }

    pub(crate) fn count(count: usize) -> Self {
        Self::Num(Number::from(count))
    }

    pub(crate) fn depth(&self) -> u32 {
        match self {
            Self::List(list) => list.depth,
            Self::Map(map) => map.depth,
            _ => 0,
        }
    }

    /// Bytes it would take with nothing shared.
    pub(crate) fn weight(&self) -> u64 {
        match self {
            Self::Str(text) => NODE + text.len() as u64,
            Self::List(list) => list.weight,
            Self::Map(map) => map.weight,
            _ => NODE,
        }
    }

    pub(crate) fn kind(&self) -> &'static str {
        match self {
            Self::Undef => "undefined",
            Self::Null => "null",
            Self::Bool(_) => "a boolean",
            Self::Num(_) => "a number",
            Self::Str(_) => "text",
            Self::List(_) => "a list",
            Self::Map(_) => "an object",
        }
    }

    pub(crate) fn truthy(&self) -> bool {
        match self {
            Self::Undef | Self::Null => false,
            Self::Bool(is) => *is,
            Self::Num(number) => number.as_f64().is_some_and(|n| n != 0.0),
            Self::Str(text) => !text.is_empty(),
            Self::List(_) | Self::Map(_) => true,
        }
    }

    pub(crate) fn is_missing(&self) -> bool {
        matches!(self, Self::Undef | Self::Null)
    }

    /// The value as a number, the way `JavaScript` takes it; `None` is its `NaN`.
    pub(crate) fn number(&self) -> Option<f64> {
        match self {
            Self::Null => Some(0.0),
            Self::Bool(is) => Some(f64::from(u8::from(*is))),
            Self::Num(number) => number.as_f64(),
            Self::Str(text) if text.trim().is_empty() => Some(0.0),
            Self::Str(text) => text.trim().parse().ok().filter(|n: &f64| n.is_finite()),
            Self::Undef | Self::List(_) | Self::Map(_) => None,
        }
    }

    pub(crate) fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Undef, Self::Undef) | (Self::Null, Self::Null) => true,
            (Self::Bool(a), Self::Bool(b)) => a == b,
            (Self::Num(a), Self::Num(b)) => a == b || (a.as_f64() == b.as_f64() && !big(a, b)),
            (Self::Str(a), Self::Str(b)) => a == b,
            (Self::List(a), Self::List(b)) => Arc::ptr_eq(a, b),
            (Self::Map(a), Self::Map(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }

    /// `==`, which takes `"5"` for 5 and `null` for `undefined`.
    pub(crate) fn loosely(&self, other: &Self) -> bool {
        match (self, other) {
            (a, b) if a.is_missing() && b.is_missing() => true,
            (Self::Num(a), Self::Str(_)) => other.number().is_some_and(|b| a.as_f64() == Some(b)),
            (Self::Str(_), Self::Num(b)) => self.number().is_some_and(|a| b.as_f64() == Some(a)),
            _ => self.same(other),
        }
    }

    pub(crate) fn order(&self, other: &Self) -> Option<std::cmp::Ordering> {
        if let (Self::Str(a), Self::Str(b)) = (self, other) {
            return Some(a.cmp(b));
        }
        if let (Self::Num(a), Self::Num(b)) = (self, other)
            && let (Some(a), Some(b)) = (a.as_i64(), b.as_i64())
        {
            return Some(a.cmp(&b));
        }
        self.number()?.partial_cmp(&other.number()?)
    }

    /// The value as JSON. The caller has looked at its weight first.
    pub(crate) fn json(&self) -> Value {
        match self {
            Self::Undef | Self::Null => Value::Null,
            Self::Bool(is) => Value::Bool(*is),
            Self::Num(number) => Value::Number(number.clone()),
            Self::Str(text) => Value::String(text.to_string()),
            Self::List(list) => Value::Array(list.items.iter().map(Self::json).collect()),
            Self::Map(map) => Value::Object(
                map.entries
                    .iter()
                    .filter(|(_, value)| !matches!(value, Self::Undef))
                    .map(|(key, value)| (key.to_string(), value.json()))
                    .collect(),
            ),
        }
    }

    /// What JSON says, refused when it holds too many values or nests too deep.
    pub(crate) fn from_json(json: Value) -> Result<Self> {
        let mut left = MAX_NODES;
        Self::read(json, &mut left, 0)
    }

    fn read(json: Value, left: &mut usize, depth: u32) -> Result<Self> {
        *left = left
            .checked_sub(1)
            .ok_or(PlanError::Budget("values in one result"))?;
        if depth > MAX_DEPTH {
            return Err(PlanError::Budget("nesting"));
        }
        Ok(match json {
            Value::Null => Self::Null,
            Value::Bool(is) => Self::Bool(is),
            Value::Number(number) => Self::Num(number),
            Value::String(text) => Self::Str(Arc::from(text)),
            Value::Array(items) => {
                let mut list = Vec::with_capacity(items.len());
                for item in items {
                    list.push(Self::read(item, left, depth + 1)?);
                }
                Self::List(Arc::new(List::new(list)))
            }
            Value::Object(fields) => {
                let mut map = BTreeMap::new();
                for (key, value) in fields {
                    map.insert(Arc::from(key), Self::read(value, left, depth + 1)?);
                }
                Self::Map(Arc::new(Map::new(map)))
            }
        })
    }
}

/// Whether two whole numbers are past what an `f64` tells apart.
fn big(a: &Number, b: &Number) -> bool {
    let whole = |n: &Number| n.is_i64() || n.is_u64();
    whole(a) && whole(b)
}
