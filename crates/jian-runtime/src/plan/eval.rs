//! Evaluating an expression. All of it is asked of the [`Meter`] first, and all of it is
//! synchronous: nothing here can wait, call a tool or reach anything but the values it is given.

mod operators;

use std::collections::BTreeMap;
use std::sync::Arc;

use super::expr::{Arg, Bind, Expr, Func, Item, Kind, Prop};
use super::meter::{ITEMS, Meter};
use super::shape::keys;
use super::value::Val;
use super::{PlanError, Result, methods, wrong};

pub(crate) type Names = BTreeMap<Arc<str>, Val>;

pub(crate) struct Eval<'a> {
    pub(crate) meter: &'a mut Meter,
    names: &'a Names,
    scope: Vec<(Arc<str>, Val)>,
}

impl<'a> Eval<'a> {
    pub(crate) fn new(meter: &'a mut Meter, names: &'a Names) -> Self {
        Self {
            meter,
            names,
            scope: Vec::new(),
        }
    }

    /// The same names and one more, for a step that goes over a list.
    pub(crate) fn with(mut self, name: &str, value: Val) -> Self {
        self.scope.push((Arc::from(name), value));
        self
    }

    fn named(&self, name: &str) -> Result<Val> {
        let inner = self.scope.iter().rev().find(|(known, _)| &**known == name);
        if let Some((_, value)) = inner {
            return Ok(value.clone());
        }
        match self.names.get(name) {
            Some(value) => Ok(value.clone()),
            None => wrong(format!("there is no `{name}`")),
        }
    }

    pub(crate) fn eval(&mut self, expr: &Expr) -> Result<Val> {
        self.meter.tick(1)?;
        match &expr.kind {
            Kind::Lit(value) => Ok(value.clone()),
            Kind::Name(name) => self.named(name),
            Kind::Text(parts) => self.joined(parts),
            Kind::Pattern(_) => wrong(
                "a regular expression is used with .test, .match, .replace or .split of a text",
            ),
            Kind::List(items) => {
                let mut list = Vec::new();
                for item in items {
                    match item {
                        Item::One(expr) => list.push(self.eval(expr)?),
                        Item::Spread(expr) => {
                            let more = self.listed(expr)?;
                            self.room(list.len() + more.len(), more.len())?;
                            list.extend(more);
                        }
                    }
                }
                self.meter.list(list)
            }
            Kind::Map(props) => self.object(props),
            Kind::Member(of, name, soft) => {
                let value = self.eval(of)?;
                if value.is_missing() && !soft {
                    let why = self.missing(of);
                    return wrong(format!("`.{name}` cannot be read: {why}"));
                }
                self.member(&value, name)
            }
            Kind::Index(of, key, soft) => {
                let value = self.eval(of)?;
                if value.is_missing() && !soft {
                    let why = self.missing(of);
                    return wrong(format!("`[…]` cannot be read: {why}"));
                }
                let key = self.eval(key)?;
                Ok(match (&value, &key) {
                    (Val::List(_) | Val::Str(_), Val::Num(_)) => {
                        let at = key.number().unwrap_or(-1.0);
                        self.at(&value, at)?
                    }
                    (_, Val::Str(name)) => self.member(&value, name)?,
                    (_, Val::Num(number)) => self.member(&value, &number.to_string())?,
                    _ => Val::Undef,
                })
            }
            Kind::Method(of, name, args, soft) => {
                if let Kind::Pattern(pattern) = &of.kind {
                    return methods::of_pattern(self, pattern, name, args);
                }
                let value = self.eval(of)?;
                if value.is_missing() {
                    if *soft {
                        return Ok(Val::Undef);
                    }
                    let why = self.missing(of);
                    return wrong(format!("`.{name}` cannot be called: {why}"));
                }
                methods::of_value(self, of, &value, name, args)
            }
            Kind::Builtin(name, args) => methods::builtin(self, name, args),
            Kind::Not(of) => Ok(Val::Bool(!self.eval(of)?.truthy())),
            Kind::Minus(of) => {
                let value = self.number(of)?;
                Ok(value.map_or(Val::Null, |n| Val::num(-n)))
            }
            Kind::Plus(of) => {
                let value = self.number(of)?;
                Ok(value.map_or(Val::Null, Val::num))
            }
            Kind::TypeOf(of) => Ok(Val::text(match self.eval(of)? {
                Val::Undef => "undefined",
                Val::Bool(_) => "boolean",
                Val::Num(_) => "number",
                Val::Str(_) => "string",
                Val::Null | Val::List(_) | Val::Map(_) => "object",
            })),
            Kind::Binary(op, left, right) => self.binary(op, left, right),
            Kind::Cond(test, yes, no) => {
                if self.eval(test)?.truthy() {
                    self.eval(yes)
                } else {
                    self.eval(no)
                }
            }
            Kind::Block(consts, last) => {
                let before = self.scope.len();
                for (bind, value) in consts {
                    let value = self.eval(value)?;
                    self.bind(bind, &value)?;
                }
                let value = self.eval(last);
                self.scope.truncate(before);
                value
            }
        }
    }

    /// Room for `more` items in a list that will have `len`, before they are put in.
    pub(crate) fn room(&mut self, len: usize, more: usize) -> Result<()> {
        if len > ITEMS {
            return Err(PlanError::Budget("100,000 items in one list"));
        }
        self.meter.alloc(super::meter::NODE * more as u64)
    }

    /// What `expr` gives, which must be a list: an object or a single value is named in the error
    /// with what it has, since it is most often the list's wrapper.
    pub(crate) fn listed(&mut self, expr: &Expr) -> Result<Vec<Val>> {
        match self.eval(expr)? {
            Val::List(list) => {
                self.meter.tick(list.items.len() as u64)?;
                Ok(list.items.clone())
            }
            Val::Str(_) => wrong(format!(
                "`{}` is text, not a list: split it or JSON.parse it",
                expr.path()
            )),
            Val::Undef => wrong(format!(
                "`{}` is not a list: {}",
                expr.path(),
                self.missing(expr)
            )),
            other => wrong(format!(
                "`{}` is {}, not a list{}",
                expr.path(),
                other.kind(),
                keys(&other)
            )),
        }
    }

    /// Why `expr` is not there: what its parent has in its place.
    pub(crate) fn missing(&mut self, expr: &Expr) -> String {
        let path = expr.path();
        if let Kind::Member(of, _, _) | Kind::Index(of, _, _) = &expr.kind
            && let Ok(parent) = self.eval(of)
        {
            return format!("`{path}` is undefined{}", keys(&parent));
        }
        format!("`{path}` is undefined")
    }

    fn object(&mut self, props: &[Prop]) -> Result<Val> {
        let mut map = BTreeMap::new();
        for prop in props {
            match prop {
                Prop::Field(key, value) => {
                    map.insert(key.clone(), self.eval(value)?);
                }
                Prop::Computed(key, value) => {
                    let key = self.eval(key)?;
                    let key = self.text_of(&key)?;
                    map.insert(key, self.eval(value)?);
                }
                Prop::Spread(value) => match self.eval(value)? {
                    Val::Map(more) => {
                        self.room(map.len() + more.entries.len(), more.entries.len())?;
                        map.extend(more.entries.iter().map(|(k, v)| (k.clone(), v.clone())));
                    }
                    other if other.is_missing() => {}
                    other => return wrong(format!("{} has no fields to spread", other.kind())),
                },
            }
        }
        self.meter.map(map)
    }

    fn at(&mut self, value: &Val, at: f64) -> Result<Val> {
        if at < 0.0 || at.fract() != 0.0 {
            return Ok(Val::Undef);
        }
        Ok(match value {
            Val::List(list) => list.items.get(at as usize).cloned().unwrap_or(Val::Undef),
            Val::Str(text) => {
                self.meter.tick(text.len() as u64 / 16 + 1)?;
                match text.chars().nth(at as usize) {
                    Some(c) => self.meter.text(c.encode_utf8(&mut [0; 4]))?,
                    None => Val::Undef,
                }
            }
            _ => Val::Undef,
        })
    }

    /// A value as text goes into text. A list or an object is its JSON, not the
    /// `[object Object]` nobody ever meant.
    pub(crate) fn text_of(&mut self, value: &Val) -> Result<Arc<str>> {
        Ok(match value {
            Val::Str(text) => text.clone(),
            Val::Undef => Arc::from("undefined"),
            Val::Null => Arc::from("null"),
            Val::Bool(is) => Arc::from(if *is { "true" } else { "false" }),
            Val::Num(number) => Arc::from(number.to_string()),
            Val::List(_) | Val::Map(_) => {
                if value.weight() > 4 * super::meter::TEXT_BYTES as u64 {
                    return Err(PlanError::Budget("1 MiB in one text"));
                }
                self.meter.alloc(value.weight())?;
                let text = value.json().to_string();
                self.meter.ask_text(text.len())?;
                Arc::from(text)
            }
        })
    }

    pub(crate) fn joined(&mut self, parts: &[Expr]) -> Result<Val> {
        let mut out = String::new();
        for part in parts {
            let value = self.eval(part)?;
            if matches!(value, Val::Undef) {
                let why = self.missing(part);
                return wrong(format!("{why}; `?? ''` leaves it out"));
            }
            let text = self.text_of(&value)?;
            self.meter.ask_text(out.len() + text.len())?;
            out.push_str(&text);
        }
        Ok(Val::Str(Arc::from(out)))
    }

    fn bind(&mut self, bind: &Bind, value: &Val) -> Result<()> {
        match bind {
            Bind::Name(name) => self.scope.push((name.clone(), value.clone())),
            Bind::Fields(fields) => {
                for (field, name) in fields {
                    self.meter.tick(1)?;
                    if value.is_missing() {
                        return wrong(format!("`{field}` cannot be taken from {}", value.kind()));
                    }
                    let taken = self.member(value, field)?;
                    self.scope.push((name.clone(), taken));
                }
            }
            Bind::Items(items) => {
                let Val::List(list) = value else {
                    return wrong(format!("{} cannot be taken apart as a list", value.kind()));
                };
                for (at, name) in items.iter().enumerate() {
                    if let Some(name) = name {
                        let item = list.items.get(at).cloned().unwrap_or(Val::Undef);
                        self.scope.push((name.clone(), item));
                    }
                }
            }
        }
        Ok(())
    }

    /// Calls the function a method was given.
    pub(crate) fn run(&mut self, func: &Func, given: &[Val]) -> Result<Val> {
        self.meter.tick(1)?;
        match func {
            Func::Named(name) => {
                let first = given.first().cloned().unwrap_or(Val::Undef);
                methods::convert(self, name, &first)
            }
            Func::Arrow(binds, body) => {
                let before = self.scope.len();
                for (at, bind) in binds.iter().enumerate() {
                    let value = given.get(at).cloned().unwrap_or(Val::Undef);
                    self.bind(bind, &value)?;
                }
                let value = self.eval(body);
                self.scope.truncate(before);
                value
            }
        }
    }

    /// The values of a call's arguments, which hold no function.
    pub(crate) fn values(&mut self, name: &str, args: &[Arg]) -> Result<Vec<Val>> {
        let mut out = Vec::new();
        for arg in args {
            match arg {
                Arg::Value(expr) => out.push(self.eval(expr)?),
                Arg::Spread(expr) => {
                    let more = self.listed(expr)?;
                    self.room(out.len() + more.len(), more.len())?;
                    out.extend(more);
                }
                Arg::Func(_) => return wrong(format!("`{name}` takes no function")),
            }
        }
        Ok(out)
    }

    /// A field, or the one property a text or a list has.
    fn member(&mut self, value: &Val, name: &str) -> Result<Val> {
        Ok(match value {
            Val::Map(map) => map.entries.get(name).cloned().unwrap_or(Val::Undef),
            Val::List(list) if matches!(name, "length" | "size") => Val::count(list.items.len()),
            Val::Str(text) if name == "length" => {
                self.meter.tick(text.len() as u64 / 64 + 1)?;
                Val::count(text.chars().count())
            }
            _ => Val::Undef,
        })
    }
}
