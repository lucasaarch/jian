//! A step's `input`: JSON whose texts may hold `${expression}`.

use serde_json::Value;

use super::eval::Eval;
use super::expr::{Expr, Kind};
use super::lex::Lexer;
use super::meter::{NODE, TEXT_BYTES};
use super::parse::{Uses, parse_tokens};
use super::value::Val;
use super::{PlanError, Result, syntax, wrong};

/// How deep an input nests.
const MAX_DEPTH: u32 = 32;

#[derive(Debug)]
pub(crate) enum Template {
    Plain(Value),
    /// The whole text is one `${…}`: what it gives goes in as it is, not as text.
    Whole(Expr),
    Text(Vec<Expr>),
    List(Vec<Template>),
    Fields(Vec<(String, Template)>),
}

impl Template {
    pub(crate) fn read(input: &Value, uses: &mut Uses, depth: u32) -> Result<Self> {
        if depth > MAX_DEPTH {
            return syntax("`input` nests too deep");
        }
        Ok(match input {
            Value::String(text) if text.contains("${") => Self::text(text, uses)?,
            Value::Array(items) => Self::List(
                items
                    .iter()
                    .map(|item| Self::read(item, uses, depth + 1))
                    .collect::<Result<_>>()?,
            ),
            Value::Object(fields) => Self::Fields(
                fields
                    .iter()
                    .map(|(key, value)| Ok((key.clone(), Self::read(value, uses, depth + 1)?)))
                    .collect::<Result<_>>()?,
            ),
            other => Self::Plain(other.clone()),
        })
    }

    fn text(text: &str, uses: &mut Uses) -> Result<Self> {
        let chars: Vec<char> = text.chars().collect();
        let literal = |text: &mut String| Expr {
            kind: Kind::Lit(Val::text(&std::mem::take(text))),
            depth: 1,
        };
        let mut parts = Vec::new();
        let mut plain = String::new();
        let mut at = 0;
        while at < chars.len() {
            if chars[at] != '$' {
                plain.push(chars[at]);
                at += 1;
            } else if chars[at..].starts_with(&['$', '$', '{']) {
                plain.push_str("${");
                at += 3;
            } else if chars[at..].starts_with(&['$', '{']) {
                if !plain.is_empty() {
                    parts.push(literal(&mut plain));
                }
                let mut lexer = Lexer::new(&chars, at + 2);
                let tokens = lexer.tokens(true)?;
                at = lexer.at();
                parts.push(uses.add(parse_tokens(tokens, lexer.patterns())?)?);
                if parts.len() == 1 && at == chars.len() {
                    return Ok(parts.pop().map_or(Self::Plain(Value::Null), Self::Whole));
                }
            } else {
                plain.push('$');
                at += 1;
            }
        }
        if parts.is_empty() {
            return Ok(Self::Plain(Value::String(plain)));
        }
        if !plain.is_empty() {
            parts.push(literal(&mut plain));
        }
        Ok(Self::Text(parts))
    }

    /// What the step is called with. Its size is asked for before it is made.
    pub(crate) fn fill(&self, eval: &mut Eval<'_>) -> Result<Value> {
        let mut room = TEXT_BYTES as u64;
        self.put(eval, &mut room, "input")
    }

    fn put(&self, eval: &mut Eval<'_>, room: &mut u64, at: &str) -> Result<Value> {
        let mut ask = |eval: &mut Eval<'_>, bytes: u64| -> Result<()> {
            *room = room
                .checked_sub(bytes)
                .ok_or(PlanError::Budget("1 MiB in one input"))?;
            eval.meter.alloc(bytes)
        };
        match self {
            Self::Plain(value) => {
                ask(eval, NODE)?;
                Ok(value.clone())
            }
            Self::Whole(expr) => {
                let value = eval.eval(expr)?;
                if matches!(value, Val::Undef) {
                    let why = eval.missing(expr);
                    return wrong(format!("{at}: {why}; `?? null` leaves it empty"));
                }
                ask(eval, value.weight())?;
                Ok(value.json())
            }
            Self::Text(parts) => {
                let value = eval.joined(parts)?;
                ask(eval, value.weight())?;
                Ok(value.json())
            }
            Self::List(items) => {
                let mut list = Vec::with_capacity(items.len());
                for item in items {
                    list.push(item.put(eval, room, at)?);
                }
                Ok(Value::Array(list))
            }
            Self::Fields(fields) => {
                let mut map = serde_json::Map::new();
                for (key, value) in fields {
                    let value = value.put(eval, room, &format!("{at}.{key}"))?;
                    map.insert(key.clone(), value);
                }
                Ok(Value::Object(map))
            }
        }
    }
}
