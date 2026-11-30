//! An expression once read.

use std::sync::Arc;

use regex::Regex;

use super::value::Val;

/// How deep an expression nests. It is read, evaluated and dropped by recursion.
pub(crate) const MAX_EXPR_DEPTH: u32 = 64;

#[derive(Debug)]
pub(crate) struct Expr {
    pub(crate) kind: Kind,
    pub(crate) depth: u32,
}

#[derive(Debug)]
pub(crate) enum Kind {
    Lit(Val),
    Name(Arc<str>),
    /// A text literal with expressions in it.
    Text(Vec<Expr>),
    Pattern(Arc<Pattern>),
    List(Vec<Item>),
    Map(Vec<Prop>),
    Member(Box<Expr>, Arc<str>, bool),
    Index(Box<Expr>, Box<Expr>, bool),
    Method(Box<Expr>, Arc<str>, Vec<Arg>, bool),
    /// A function of the language's own: `Math.max`, `Object.keys`, `Number`.
    Builtin(String, Vec<Arg>),
    Not(Box<Expr>),
    Minus(Box<Expr>),
    Plus(Box<Expr>),
    TypeOf(Box<Expr>),
    Binary(&'static str, Box<Expr>, Box<Expr>),
    Cond(Box<Expr>, Box<Expr>, Box<Expr>),
    /// `const`s and what comes back of them.
    Block(Vec<(Bind, Expr)>, Box<Expr>),
}

/// A regular expression, read by a matcher that cannot backtrack.
#[derive(Debug)]
pub(crate) struct Pattern {
    pub(crate) regex: Regex,
    pub(crate) global: bool,
}

#[derive(Debug)]
pub(crate) enum Item {
    One(Expr),
    Spread(Expr),
}

#[derive(Debug)]
pub(crate) enum Prop {
    Field(Arc<str>, Expr),
    Computed(Expr, Expr),
    Spread(Expr),
}

#[derive(Debug)]
pub(crate) enum Arg {
    Value(Expr),
    Spread(Expr),
    Func(Func),
}

/// A function handed to a method. It is never a value: it cannot be kept, called by name or given
/// itself, which is what makes recursion impossible to write.
#[derive(Debug)]
pub(crate) enum Func {
    Arrow(Vec<Bind>, Expr),
    Named(String),
}

/// What a parameter or a `const` takes apart.
#[derive(Debug)]
pub(crate) enum Bind {
    Name(Arc<str>),
    Fields(Vec<(Arc<str>, Arc<str>)>),
    Items(Vec<Option<Arc<str>>>),
}

impl Expr {
    /// How the expression reads where it is a path, for an error to name it.
    pub(crate) fn path(&self) -> String {
        match &self.kind {
            Kind::Name(name) => name.to_string(),
            Kind::Member(of, name, _) => format!("{}.{name}", of.path()),
            Kind::Index(of, _, _) => format!("{}[…]", of.path()),
            Kind::Method(of, name, _, _) => format!("{}.{name}(…)", of.path()),
            Kind::Builtin(name, _) => format!("{name}(…)"),
            _ => "this value".to_owned(),
        }
    }
}

impl Kind {
    pub(crate) fn depth(&self) -> u32 {
        let args = |args: &Vec<Arg>| args.iter().map(Arg::depth).max().unwrap_or(0);
        1 + match self {
            Self::Lit(_) | Self::Name(_) | Self::Pattern(_) => 0,
            Self::Text(parts) => parts.iter().map(|part| part.depth).max().unwrap_or(0),
            Self::List(items) => items
                .iter()
                .map(|(Item::One(e) | Item::Spread(e))| e.depth)
                .max()
                .unwrap_or(0),
            Self::Map(props) => props
                .iter()
                .map(|prop| match prop {
                    Prop::Field(_, e) | Prop::Spread(e) => e.depth,
                    Prop::Computed(key, e) => key.depth.max(e.depth),
                })
                .max()
                .unwrap_or(0),
            Self::Member(of, _, _)
            | Self::Not(of)
            | Self::Minus(of)
            | Self::Plus(of)
            | Self::TypeOf(of) => of.depth,
            Self::Index(a, b, _) | Self::Binary(_, a, b) => a.depth.max(b.depth),
            Self::Method(of, _, given, _) => of.depth.max(args(given)),
            Self::Builtin(_, given) => args(given),
            Self::Cond(a, b, c) => a.depth.max(b.depth).max(c.depth),
            Self::Block(consts, last) => consts
                .iter()
                .map(|(_, e)| e.depth)
                .max()
                .unwrap_or(0)
                .max(last.depth),
        }
    }
}

impl Arg {
    fn depth(&self) -> u32 {
        match self {
            Self::Value(e) | Self::Spread(e) | Self::Func(Func::Arrow(_, e)) => e.depth,
            Self::Func(Func::Named(_)) => 0,
        }
    }
}
