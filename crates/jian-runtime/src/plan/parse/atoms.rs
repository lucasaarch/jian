//! What an expression is built from: literals, names, lists, objects and templates.

use std::sync::Arc;

use super::super::expr::{Expr, Item, Kind, Prop};
use super::super::lex::{Piece, Tok};
use super::super::value::Val;
use super::super::{Result, syntax};
use super::{ARROW, CALLS, FUNCTIONS, NAMESPACES, Parser, node};

impl Parser {
    pub(super) fn primary(&mut self) -> Result<Expr> {
        let Some(tok) = self.tokens.get(self.at).cloned() else {
            return syntax("an expression is missing at the end");
        };
        match tok {
            Tok::Num(number) => {
                self.at += 1;
                node(Kind::Lit(Val::Num(number)))
            }
            Tok::Text(text) => {
                self.at += 1;
                node(Kind::Lit(Val::text(&text)))
            }
            Tok::Pattern(pattern) => {
                self.at += 1;
                node(Kind::Pattern(pattern))
            }
            Tok::Template(pieces) => {
                self.at += 1;
                self.template(pieces)
            }
            Tok::Name(name) => self.named(&name),
            Tok::Op("(") => {
                if self.closes_an_arrow() {
                    return syntax(ARROW);
                }
                self.at += 1;
                let inner = self.expr()?;
                self.need(")")?;
                Ok(inner)
            }
            Tok::Op("[") => {
                self.at += 1;
                let mut items = Vec::new();
                while !self.skip("]") {
                    items.push(if self.skip("...") {
                        Item::Spread(self.expr()?)
                    } else {
                        Item::One(self.expr()?)
                    });
                    if !self.skip(",") && self.op(0) != Some("]") {
                        self.need("]")?;
                    }
                }
                node(Kind::List(items))
            }
            Tok::Op("{") => {
                self.at += 1;
                self.object()
            }
            Tok::Op(_) => self.unexpected(),
        }
    }

    fn named(&mut self, name: &str) -> Result<Expr> {
        self.at += 1;
        match name {
            "true" => return node(Kind::Lit(Val::Bool(true))),
            "false" => return node(Kind::Lit(Val::Bool(false))),
            "null" | "NaN" => return node(Kind::Lit(Val::Null)),
            "undefined" => return node(Kind::Lit(Val::Undef)),
            "new" if self.is_name("Set") => {
                self.at += 1;
                self.need("(")?;
                let args = self.args()?;
                return node(Kind::Builtin("Set".to_owned(), args));
            }
            "new" | "Date" => {
                return syntax(
                    "there is no `new` but `new Set(list)`, and no Date: ISO times compare as text",
                );
            }
            "async" => return syntax(ARROW),
            _ => {}
        }
        if self.op(0) == Some("=>") {
            return syntax(ARROW);
        }
        let is_bound = self.bound.iter().any(|bound| &**bound == name);
        if !is_bound && NAMESPACES.contains(&name) && self.skip(".") {
            let function = self.name()?;
            if !self.skip("(") {
                return syntax(format!("`{name}.{function}` is a function: call it"));
            }
            let args = self.args()?;
            return node(Kind::Builtin(format!("{name}.{function}"), args));
        }
        if self.op(0) == Some("(") {
            if FUNCTIONS.contains(&name) {
                self.at += 1;
                let args = self.args()?;
                return node(Kind::Builtin(name.to_owned(), args));
            }
            return syntax(CALLS);
        }
        let name: Arc<str> = Arc::from(name);
        if !is_bound {
            self.uses.insert(name.clone());
        }
        node(Kind::Name(name))
    }

    fn template(&mut self, pieces: Vec<Piece>) -> Result<Expr> {
        let mut parts = Vec::new();
        for piece in pieces {
            parts.push(match piece {
                Piece::Text(text) => node(Kind::Lit(Val::text(&text)))?,
                Piece::Code(tokens) => {
                    let (outer, at) = (std::mem::replace(&mut self.tokens, tokens), self.at);
                    self.at = 0;
                    let part = self.expr()?;
                    if self.at < self.tokens.len() {
                        return self.unexpected();
                    }
                    self.tokens = outer;
                    self.at = at;
                    part
                }
            });
        }
        node(Kind::Text(parts))
    }

    fn object(&mut self) -> Result<Expr> {
        let mut props = Vec::new();
        while !self.skip("}") {
            if self.skip("...") {
                props.push(Prop::Spread(self.expr()?));
            } else if self.skip("[") {
                let key = self.expr()?;
                self.need("]")?;
                self.need(":")?;
                props.push(Prop::Computed(key, self.expr()?));
            } else {
                let (key, plain): (Arc<str>, bool) = match self.tokens.get(self.at) {
                    Some(Tok::Name(name)) => (Arc::from(name.as_str()), true),
                    Some(Tok::Text(text)) => (Arc::from(text.as_str()), false),
                    Some(Tok::Num(number)) => (Arc::from(number.to_string()), false),
                    _ => return self.unexpected(),
                };
                if plain && self.op(1) != Some(":") {
                    let value = self.named(&key)?;
                    props.push(Prop::Field(key, value));
                } else {
                    self.at += 1;
                    self.need(":")?;
                    props.push(Prop::Field(key, self.expr()?));
                }
            }
            if !self.skip(",") && self.op(0) != Some("}") {
                self.need("}")?;
            }
        }
        node(Kind::Map(props))
    }
}
