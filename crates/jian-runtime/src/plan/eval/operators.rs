//! Operators. They are `JavaScript`'s but for one thing: what is not there is an error, never a
//! `NaN` that goes on into a total.

use std::sync::Arc;

use super::super::expr::Expr;
use super::super::value::Val;
use super::super::{Result, wrong};
use super::Eval;

impl Eval<'_> {
    /// A number for arithmetic. An operand that is not there is an error, where `JavaScript` would
    /// go on with `NaN` and give a total that says nothing.
    pub(super) fn number(&mut self, expr: &Expr) -> Result<Option<f64>> {
        let value = self.eval(expr)?;
        if matches!(value, Val::Undef) {
            let why = self.missing(expr);
            return wrong(format!("{why}; `?? 0` counts it as nothing"));
        }
        Ok(value.number())
    }

    pub(super) fn binary(&mut self, op: &str, left: &Expr, right: &Expr) -> Result<Val> {
        let first = self.eval(left)?;
        match op {
            "&&" if !first.truthy() => return Ok(first),
            "||" if first.truthy() => return Ok(first),
            "??" if !first.is_missing() => return Ok(first),
            "&&" | "||" | "??" => return self.eval(right),
            _ => {}
        }
        let second = self.eval(right)?;
        let texts = |v: &Val| matches!(v, Val::Str(_) | Val::List(_) | Val::Map(_));
        match op {
            "===" => {
                return Ok(Val::Bool(
                    self.compared(&first, &second)? && first.same(&second),
                ));
            }
            "!==" => {
                return Ok(Val::Bool(
                    !(self.compared(&first, &second)? && first.same(&second)),
                ));
            }
            "==" => {
                return Ok(Val::Bool(
                    self.compared(&first, &second)? && first.loosely(&second),
                ));
            }
            "!=" => {
                return Ok(Val::Bool(
                    !(self.compared(&first, &second)? && first.loosely(&second)),
                ));
            }
            "<" | ">" | "<=" | ">=" => {
                self.compared(&first, &second)?;
                let order = first.order(&second);
                return Ok(Val::Bool(order.is_some_and(|order| match op {
                    "<" => order.is_lt(),
                    ">" => order.is_gt(),
                    "<=" => order.is_le(),
                    _ => order.is_ge(),
                })));
            }
            _ => {}
        }
        for (value, expr) in [(&first, left), (&second, right)] {
            if matches!(value, Val::Undef) {
                let why = self.missing(expr);
                let fix = if op == "+" && (texts(&first) || texts(&second)) {
                    "`?? ''` leaves it out"
                } else {
                    "`?? 0` counts it as nothing"
                };
                return wrong(format!("{why}; {fix}"));
            }
        }
        if op == "+" && (texts(&first) || texts(&second)) {
            let (a, b) = (self.text_of(&first)?, self.text_of(&second)?);
            self.meter.ask_text(a.len() + b.len())?;
            return Ok(Val::Str(Arc::from(format!("{a}{b}"))));
        }
        // Whole numbers stay whole past 2^53, where a float would not.
        if let (Val::Num(a), Val::Num(b)) = (&first, &second)
            && let (Some(a), Some(b)) = (a.as_i64(), b.as_i64())
            && let Some(exact) = match op {
                "+" => a.checked_add(b),
                "-" => a.checked_sub(b),
                "*" => a.checked_mul(b),
                "%" => a.checked_rem(b),
                _ => None,
            }
        {
            return Ok(Val::Num(exact.into()));
        }
        let (Some(a), Some(b)) = (first.number(), second.number()) else {
            return Ok(Val::Null);
        };
        Ok(Val::num(match op {
            "+" => a + b,
            "-" => a - b,
            "*" => a * b,
            "/" => a / b,
            _ => a % b,
        }))
    }

    /// Comparing two long texts is work too.
    fn compared(&mut self, a: &Val, b: &Val) -> Result<bool> {
        if let (Val::Str(a), Val::Str(b)) = (a, b) {
            self.meter.tick(a.len().min(b.len()) as u64 / 64)?;
        }
        Ok(true)
    }
}
