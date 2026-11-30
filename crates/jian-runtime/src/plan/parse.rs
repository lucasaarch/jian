//! Reading an expression. What the language does not have is refused here, by saying what to write
//! in its place, before any step of the plan has run.

mod atoms;
mod functions;

use std::collections::BTreeSet;
use std::sync::Arc;

use super::expr::{Expr, Kind, MAX_EXPR_DEPTH};
use super::lex::{Lexer, Tok};
use super::{Result, syntax};

/// Names the language owns; a step cannot be called by one.
pub(crate) const OWNED: [&str; 22] = [
    "Math",
    "JSON",
    "Object",
    "Array",
    "Number",
    "String",
    "Boolean",
    "Set",
    "undefined",
    "null",
    "true",
    "false",
    "const",
    "let",
    "var",
    "return",
    "new",
    "typeof",
    "item",
    "index",
    "parseInt",
    "parseFloat",
];
const FUNCTIONS: [&str; 5] = ["Number", "String", "Boolean", "parseInt", "parseFloat"];
const NAMESPACES: [&str; 6] = ["Math", "JSON", "Object", "Array", "Number", "String"];
const CALLS: &str = "a tool is called by a step, not in an expression: add a step and use its name";
const ASSIGN: &str = "there is no assignment: make a new value, such as `{...a, [key]: value}`, \
     or use Object.groupBy";
const ARROW: &str = "a function can only be handed to a method, such as `list.map(x => x.id)`";

/// An expression and the names it takes from outside.
#[derive(Debug)]
pub(crate) struct Parsed {
    pub(crate) expr: Expr,
    pub(crate) uses: BTreeSet<Arc<str>>,
    patterns: usize,
}

/// Regular expressions in one step.
const STEP_PATTERNS: usize = 32;

/// What the expressions of one step take from outside, and how many regular expressions they have.
#[derive(Default)]
pub(crate) struct Uses {
    pub(crate) names: BTreeSet<Arc<str>>,
    patterns: usize,
}

impl Uses {
    pub(crate) fn add(&mut self, parsed: Parsed) -> Result<Expr> {
        self.names.extend(parsed.uses);
        self.patterns += parsed.patterns;
        if self.patterns > STEP_PATTERNS {
            return syntax("a step has at most 32 regular expressions");
        }
        Ok(parsed.expr)
    }
}

pub(crate) fn parse(text: &str) -> Result<Parsed> {
    let chars: Vec<char> = text.chars().collect();
    let mut lexer = Lexer::new(&chars, 0);
    let tokens = lexer.tokens(false)?;
    parse_tokens(tokens, lexer.patterns())
}

pub(crate) fn parse_tokens(tokens: Vec<Tok>, patterns: usize) -> Result<Parsed> {
    let mut parser = Parser {
        tokens,
        at: 0,
        level: 0,
        bound: Vec::new(),
        uses: BTreeSet::new(),
    };
    let expr = parser.body(false)?;
    parser.skip(";");
    if parser.at < parser.tokens.len() {
        return parser.unexpected();
    }
    Ok(Parsed {
        expr,
        uses: parser.uses,
        patterns,
    })
}

struct Parser {
    tokens: Vec<Tok>,
    at: usize,
    level: u32,
    /// The names of the parameters and `const`s in reach.
    bound: Vec<Arc<str>>,
    uses: BTreeSet<Arc<str>>,
}

fn node(kind: Kind) -> Result<Expr> {
    let depth = kind.depth();
    if depth > MAX_EXPR_DEPTH {
        return syntax("the expression nests too deep; split it over two steps");
    }
    Ok(Expr { kind, depth })
}

/// What binds tighter has the larger number.
fn power(op: &str) -> Option<u8> {
    Some(match op {
        "??" => 1,
        "||" => 2,
        "&&" => 3,
        "==" | "!=" | "===" | "!==" => 4,
        "<" | ">" | "<=" | ">=" => 5,
        "+" | "-" => 6,
        "*" | "/" | "%" => 7,
        _ => return None,
    })
}

impl Parser {
    fn op(&self, ahead: usize) -> Option<&'static str> {
        match self.tokens.get(self.at + ahead) {
            Some(Tok::Op(op)) => Some(op),
            _ => None,
        }
    }

    fn skip(&mut self, op: &str) -> bool {
        let is = self.op(0) == Some(op);
        self.at += usize::from(is);
        is
    }

    fn need(&mut self, op: &str) -> Result<()> {
        if self.skip(op) {
            return Ok(());
        }
        if matches!(self.op(0), Some("=" | "+=" | "-=" | "++" | "--")) {
            return syntax(ASSIGN);
        }
        let found = self.found();
        syntax(format!("`{op}` is missing before {found}"))
    }

    fn found(&self) -> String {
        match self.tokens.get(self.at) {
            None => "the end".to_owned(),
            Some(Tok::Op(op)) => format!("`{op}`"),
            Some(Tok::Name(name)) => format!("`{name}`"),
            Some(Tok::Num(number)) => format!("`{number}`"),
            Some(Tok::Text(_) | Tok::Template(_)) => "a text".to_owned(),
            Some(Tok::Pattern(_)) => "a regular expression".to_owned(),
        }
    }

    fn unexpected<T>(&self) -> Result<T> {
        match self.op(0) {
            Some("=" | "+=" | "-=" | "++" | "--") => syntax(ASSIGN),
            Some("=>") => syntax(ARROW),
            _ => {
                let found = self.found();
                syntax(format!("{found} is not expected here"))
            }
        }
    }

    fn name(&mut self) -> Result<Arc<str>> {
        match self.tokens.get(self.at) {
            Some(Tok::Name(name)) => {
                let name = Arc::from(name.as_str());
                self.at += 1;
                Ok(name)
            }
            _ => self.unexpected(),
        }
    }

    fn is_name(&self, name: &str) -> bool {
        matches!(self.tokens.get(self.at), Some(Tok::Name(found)) if found == name)
    }

    fn deeper<T>(&mut self, read: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        self.level += 1;
        // One level of an expression is read by two calls that count: `expr` and `unary`.
        if self.level > 2 * MAX_EXPR_DEPTH {
            return syntax("the expression nests too deep; split it over two steps");
        }
        let result = read(self);
        self.level -= 1;
        result
    }

    /// `const`s and a `return`, or an expression alone.
    fn body(&mut self, braced: bool) -> Result<Expr> {
        let before = self.bound.len();
        let mut consts = Vec::new();
        while self.is_name("const") || self.is_name("let") {
            self.at += 1;
            let bind = self.bind()?;
            self.need("=")?;
            let value = self.expr()?;
            self.reach(&bind);
            consts.push((bind, value));
            self.skip(";");
        }
        for word in ["if", "for", "while", "function", "class", "var", "try"] {
            if self.is_name(word) {
                return syntax(format!(
                    "there is no `{word}`: use `a ? b : c`, map, filter or reduce"
                ));
            }
        }
        let returns = self.is_name("return");
        if returns {
            self.at += 1;
        } else if braced {
            return syntax("a function's `{` body is `const`s and a `return`");
        }
        let last = self.expr()?;
        self.bound.truncate(before);
        if consts.is_empty() {
            Ok(last)
        } else {
            node(Kind::Block(consts, Box::new(last)))
        }
    }

    fn expr(&mut self) -> Result<Expr> {
        self.deeper(|parser| {
            let test = parser.binary(1)?;
            if !parser.skip("?") {
                return Ok(test);
            }
            let yes = parser.expr()?;
            parser.need(":")?;
            let no = parser.expr()?;
            node(Kind::Cond(Box::new(test), Box::new(yes), Box::new(no)))
        })
    }

    fn binary(&mut self, least: u8) -> Result<Expr> {
        let mut left = self.unary()?;
        while let Some(op) = self.op(0)
            && let Some(power) = power(op)
            && power >= least
        {
            self.at += 1;
            let right = self.binary(power + 1)?;
            left = node(Kind::Binary(op, Box::new(left), Box::new(right)))?;
        }
        Ok(left)
    }

    fn unary(&mut self) -> Result<Expr> {
        self.deeper(|parser| {
            for (op, make) in [
                ("!", Kind::Not as fn(Box<Expr>) -> Kind),
                ("-", Kind::Minus),
                ("+", Kind::Plus),
            ] {
                if parser.skip(op) {
                    let of = parser.unary()?;
                    return node(make(Box::new(of)));
                }
            }
            if parser.is_name("typeof") {
                parser.at += 1;
                let of = parser.unary()?;
                return node(Kind::TypeOf(Box::new(of)));
            }
            if parser.is_name("await") {
                // What a step returned is there already.
                parser.at += 1;
                return parser.unary();
            }
            let start = parser.primary()?;
            parser.postfix(start)
        })
    }

    fn postfix(&mut self, start: Expr) -> Result<Expr> {
        let mut of = start;
        // Once a chain has a `?.`, what follows it is not there either.
        let mut soft = false;
        loop {
            if self.skip("?.") {
                soft = true;
                if self.op(0) == Some("(") {
                    return syntax(CALLS);
                }
                if !self.skip("[") {
                    of = self.member(of, soft)?;
                    continue;
                }
            } else if self.skip(".") {
                of = self.member(of, soft)?;
                continue;
            } else if !self.skip("[") {
                if self.op(0) == Some("(") {
                    return syntax(CALLS);
                }
                return Ok(of);
            }
            let key = self.expr()?;
            self.need("]")?;
            of = node(Kind::Index(Box::new(of), Box::new(key), soft))?;
        }
    }

    fn member(&mut self, of: Expr, soft: bool) -> Result<Expr> {
        let name = self.name()?;
        if self.skip("(") {
            let args = self.args()?;
            return node(Kind::Method(Box::new(of), name, args, soft));
        }
        node(Kind::Member(Box::new(of), name, soft))
    }
}
