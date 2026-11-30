//! What a method is called with: values, and the functions that can be written nowhere else.

use super::super::expr::{Arg, Bind, Func};
use super::super::lex::Tok;
use super::super::{Result, syntax};
use super::{FUNCTIONS, Parser};

impl Parser {
    pub(super) fn reach(&mut self, bind: &Bind) {
        match bind {
            Bind::Name(name) => self.bound.push(name.clone()),
            Bind::Fields(fields) => {
                self.bound
                    .extend(fields.iter().map(|(_, name)| name.clone()));
            }
            Bind::Items(items) => self.bound.extend(items.iter().flatten().cloned()),
        }
    }

    pub(super) fn bind(&mut self) -> Result<Bind> {
        if self.skip("{") {
            let mut fields = Vec::new();
            while !self.skip("}") {
                let field = self.name()?;
                let name = if self.skip(":") {
                    self.name()?
                } else {
                    field.clone()
                };
                fields.push((field, name));
                if !self.skip(",") && self.op(0) != Some("}") {
                    return self.unexpected();
                }
            }
            return Ok(Bind::Fields(fields));
        }
        if self.skip("[") {
            let mut items = Vec::new();
            while !self.skip("]") {
                if self.skip(",") {
                    items.push(None);
                    continue;
                }
                items.push(Some(self.name()?));
                if !self.skip(",") && self.op(0) != Some("]") {
                    return self.unexpected();
                }
            }
            return Ok(Bind::Items(items));
        }
        Ok(Bind::Name(self.name()?))
    }

    pub(super) fn args(&mut self) -> Result<Vec<Arg>> {
        let mut args = Vec::new();
        while !self.skip(")") {
            args.push(self.arg()?);
            if !self.skip(",") && self.op(0) != Some(")") {
                self.need(")")?;
            }
        }
        Ok(args)
    }

    fn arg(&mut self) -> Result<Arg> {
        if self.skip("...") {
            return Ok(Arg::Spread(self.expr()?));
        }
        if self.is_name("async") {
            self.at += 1;
        }
        if let Some(Tok::Name(name)) = self.tokens.get(self.at) {
            if self.op(1) == Some("=>") {
                let bind = Bind::Name(self.name()?);
                return self.arrow(vec![bind]);
            }
            if FUNCTIONS.contains(&name.as_str()) && matches!(self.op(1), Some(")" | ",")) {
                let name = name.clone();
                self.at += 1;
                return Ok(Arg::Func(Func::Named(name)));
            }
            if name == "function" {
                return syntax("write the function as an arrow: `x => x.id`");
            }
        }
        if self.op(0) == Some("(") && self.closes_an_arrow() {
            self.at += 1;
            let mut binds = Vec::new();
            while !self.skip(")") {
                binds.push(self.bind()?);
                if !self.skip(",") && self.op(0) != Some(")") {
                    return self.unexpected();
                }
            }
            return self.arrow(binds);
        }
        Ok(Arg::Value(self.expr()?))
    }

    /// Whether the `(` here is closed right before a `=>`.
    pub(super) fn closes_an_arrow(&self) -> bool {
        let mut open = 0usize;
        for (at, tok) in self.tokens[self.at..].iter().enumerate() {
            match tok {
                Tok::Op("(" | "[" | "{") => open += 1,
                Tok::Op(")" | "]" | "}") => {
                    open = open.saturating_sub(1);
                    if open == 0 {
                        return self.op(at + 1) == Some("=>");
                    }
                }
                _ => {}
            }
        }
        false
    }

    fn arrow(&mut self, binds: Vec<Bind>) -> Result<Arg> {
        self.need("=>")?;
        let before = self.bound.len();
        for bind in &binds {
            self.reach(bind);
        }
        let body = self.deeper(|parser| {
            if !parser.skip("{") {
                return parser.body(false);
            }
            let body = parser.body(true)?;
            parser.skip(";");
            parser.need("}")?;
            Ok(body)
        })?;
        self.bound.truncate(before);
        Ok(Arg::Func(Func::Arrow(binds, body)))
    }
}
