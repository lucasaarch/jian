//! An expression's text, cut into tokens.

use std::sync::Arc;

use regex::{Regex, RegexBuilder};
use serde_json::Number;

use super::expr::Pattern;
use super::{Result, syntax};

/// How deep templates nest in one another.
const MAX_TEMPLATES: u32 = 8;
/// Regular expressions in one expression: each is compiled when it is read.
const MAX_PATTERNS: usize = 8;
/// The longest regular expression.
const MAX_PATTERN: usize = 300;
/// The most a regular expression may take once compiled: one written short can stand for a long
/// one (`(a{99}){99}`).
const MAX_COMPILED: usize = 64 * 1024;

#[derive(Clone, Debug)]
pub(crate) enum Tok {
    Num(Number),
    Text(String),
    Name(String),
    Op(&'static str),
    Template(Vec<Piece>),
    Pattern(Arc<Pattern>),
}

/// A part of a template: text, or the tokens of what stands between `${` and `}`.
#[derive(Clone, Debug)]
pub(crate) enum Piece {
    Text(String),
    Code(Vec<Tok>),
}

const OPS: [&str; 38] = [
    "===", "!==", "...", "**=", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--",
    "+=", "-=", "**", "+", "-", "*", "/", "%", "(", ")", "[", "]", "{", "}", ",", ".", ":", "?",
    "<", ">", "=", "!", ";",
];

pub(crate) struct Lexer<'a> {
    chars: &'a [char],
    at: usize,
    templates: u32,
    patterns: usize,
}

impl<'a> Lexer<'a> {
    pub(crate) fn new(chars: &'a [char], at: usize) -> Self {
        Self {
            chars,
            at,
            templates: 0,
            patterns: 0,
        }
    }

    pub(crate) fn patterns(&self) -> usize {
        self.patterns
    }

    pub(crate) fn at(&self) -> usize {
        self.at
    }

    fn peek(&self, ahead: usize) -> Option<char> {
        self.chars.get(self.at + ahead).copied()
    }

    /// The tokens up to the end, or with `inside` up to and past the `}` that closes a `${`.
    pub(crate) fn tokens(&mut self, inside: bool) -> Result<Vec<Tok>> {
        let mut out: Vec<Tok> = Vec::new();
        let mut open = 0u32;
        loop {
            let Some(c) = self.peek(0) else {
                return if inside {
                    syntax("a `${` is not closed with `}`")
                } else {
                    Ok(out)
                };
            };
            if c.is_whitespace() {
                self.at += 1;
                continue;
            }
            if c == '/' && self.peek(1) == Some('/') {
                while self.peek(0).is_some_and(|c| c != '\n') {
                    self.at += 1;
                }
                continue;
            }
            if c.is_ascii_digit() || (c == '.' && self.peek(1).is_some_and(|c| c.is_ascii_digit()))
            {
                out.push(self.number()?);
            } else if c.is_alphabetic() || c == '_' || c == '$' {
                let start = self.at;
                while self
                    .peek(0)
                    .is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$')
                {
                    self.at += 1;
                }
                out.push(Tok::Name(self.chars[start..self.at].iter().collect()));
            } else if c == '"' || c == '\'' {
                self.at += 1;
                out.push(Tok::Text(self.quoted(c)?));
            } else if c == '`' {
                self.at += 1;
                out.push(self.template()?);
            } else if c == '/' && !ends_a_value(out.last()) {
                out.push(self.pattern()?);
            } else {
                let op = self.op(c)?;
                if op == "{" {
                    open += 1;
                } else if op == "}" {
                    if open == 0 && inside {
                        return Ok(out);
                    }
                    open = open.saturating_sub(1);
                }
                out.push(Tok::Op(op));
            }
        }
    }

    fn op(&mut self, c: char) -> Result<&'static str> {
        for op in OPS {
            let fits = op
                .chars()
                .enumerate()
                .all(|(i, part)| self.peek(i) == Some(part));
            // `a ?.5 : b` is a choice, not a chain.
            if fits && !(op == "?." && self.peek(2).is_some_and(|c| c.is_ascii_digit())) {
                self.at += op.len();
                return Ok(op);
            }
        }
        syntax(format!("`{c}` is not understood here"))
    }

    fn number(&mut self) -> Result<Tok> {
        let start = self.at;
        while let Some(c) = self.peek(0) {
            let sign = matches!(c, '+' | '-')
                && matches!(self.chars[self.at - 1], 'e' | 'E')
                && self.at > start;
            if !(c.is_ascii_alphanumeric() || c == '.' || c == '_' || sign) {
                break;
            }
            self.at += 1;
        }
        let text: String = self.chars[start..self.at]
            .iter()
            .filter(|c| **c != '_')
            .collect();
        if let Ok(whole) = text.parse::<i64>() {
            return Ok(Tok::Num(Number::from(whole)));
        }
        match text.parse::<f64>().ok().and_then(Number::from_f64) {
            Some(number) => Ok(Tok::Num(number)),
            None => syntax(format!("`{text}` is not a number")),
        }
    }

    fn escaped(&mut self, out: &mut String) -> Result<()> {
        let Some(c) = self.peek(0) else {
            return syntax("a text is not closed");
        };
        self.at += 1;
        match c {
            'n' => out.push('\n'),
            't' => out.push('\t'),
            'r' => out.push('\r'),
            '0' => out.push('\0'),
            '\n' => {}
            'u' => {
                let braced = self.peek(0) == Some('{');
                let from = self.at + usize::from(braced);
                let len = if braced {
                    self.chars[from..].iter().take(8).position(|c| *c == '}')
                } else {
                    Some(4)
                };
                let code = len
                    .and_then(|len| self.chars.get(from..from + len))
                    .map(|digits| digits.iter().collect::<String>())
                    .and_then(|digits| u32::from_str_radix(&digits, 16).ok());
                let (Some(len), Some(code)) = (len, code) else {
                    return syntax("a `\\u` is not followed by a character's number");
                };
                // Half of a pair is no character of its own.
                out.push(char::from_u32(code).unwrap_or('\u{fffd}'));
                self.at = from + len + usize::from(braced);
            }
            other => out.push(other),
        }
        Ok(())
    }

    fn quoted(&mut self, end: char) -> Result<String> {
        let mut out = String::new();
        loop {
            let Some(c) = self.peek(0) else {
                return syntax("a text is not closed");
            };
            self.at += 1;
            match c {
                '\\' => self.escaped(&mut out)?,
                c if c == end => return Ok(out),
                c => out.push(c),
            }
        }
    }

    fn template(&mut self) -> Result<Tok> {
        self.templates += 1;
        if self.templates > MAX_TEMPLATES {
            return syntax("templates nest too deep");
        }
        let mut pieces = Vec::new();
        let mut text = String::new();
        loop {
            let Some(c) = self.peek(0) else {
                return syntax("a template is not closed with a backtick");
            };
            self.at += 1;
            match c {
                '\\' => self.escaped(&mut text)?,
                '`' => {
                    pieces.push(Piece::Text(text));
                    self.templates -= 1;
                    return Ok(Tok::Template(pieces));
                }
                '$' if self.peek(0) == Some('{') => {
                    self.at += 1;
                    pieces.push(Piece::Text(std::mem::take(&mut text)));
                    pieces.push(Piece::Code(self.tokens(true)?));
                }
                c => text.push(c),
            }
        }
    }

    fn pattern(&mut self) -> Result<Tok> {
        self.at += 1;
        let mut source = String::new();
        let mut class = false;
        loop {
            let Some(c) = self.peek(0).filter(|c| *c != '\n') else {
                return syntax("a regular expression is not closed with `/`");
            };
            self.at += 1;
            match c {
                '/' if !class => break,
                '\\' if self.peek(0) == Some('/') => self.at += 1,
                '\\' => {
                    source.push(c);
                    source.extend(self.peek(0));
                    self.at += 1;
                    continue;
                }
                '[' => class = true,
                ']' => class = false,
                _ => {}
            }
            source.push(c);
        }
        if source.len() > MAX_PATTERN {
            return syntax("a regular expression is too long");
        }
        self.patterns += 1;
        if self.patterns > MAX_PATTERNS {
            return syntax("an expression has at most 8 regular expressions: join them with `|`");
        }
        let start = self.at;
        while self.peek(0).is_some_and(char::is_alphanumeric) {
            self.at += 1;
        }
        let flags: String = self.chars[start..self.at].iter().collect();
        let regex = compile(&source, &flags)?;
        Ok(Tok::Pattern(Arc::new(Pattern {
            regex,
            global: flags.contains('g'),
        })))
    }
}

/// `\d`, `\w` and `\s` are ASCII, as `JavaScript` has them: their Unicode forms are thousands of
/// states each, and what a match costs grows with them.
fn compile(source: &str, flags: &str) -> Result<Regex> {
    let ascii = source
        .replace("\\\\", "\u{0}")
        .replace("\\d", "[0-9]")
        .replace("\\w", "[0-9A-Za-z_]")
        .replace("\\s", "[ \\t\\r\\n\\x0B\\x0C]")
        .replace("\\D", "[^0-9]")
        .replace("\\W", "[^0-9A-Za-z_]")
        .replace("\\S", "[^ \\t\\r\\n\\x0B\\x0C]")
        .replace("\\b", "(?-u:\\b)")
        .replace('\u{0}', "\\\\");
    RegexBuilder::new(&ascii)
        .case_insensitive(flags.contains('i'))
        .multi_line(flags.contains('m'))
        .dot_matches_new_line(flags.contains('s'))
        .size_limit(MAX_COMPILED)
        .dfa_size_limit(MAX_COMPILED)
        .nest_limit(16)
        .build()
        .or_else(|_| {
            syntax(format!(
                "`/{source}/` cannot be used: it is too large, or has a look-around or a \
                 back-reference"
            ))
        })
}

fn ends_a_value(tok: Option<&Tok>) -> bool {
    match tok {
        None => false,
        Some(Tok::Op(op)) => matches!(*op, ")" | "]" | "}"),
        Some(Tok::Name(name)) => name != "return" && name != "typeof",
        Some(_) => true,
    }
}
