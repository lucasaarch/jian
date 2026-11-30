//! Reading a plan. All of it is read before any of it runs: a mistake in the last step must not be
//! found after the first has changed something.

use std::collections::BTreeSet;
use std::sync::Arc;

use serde_json::Value;

use super::eval::{Eval, Names};
use super::expr::Expr;
use super::parse::{OWNED, Uses, parse};
use super::run::{Calls, Found, Limits};
use super::template::Template;
use super::value::Val;
use super::{Result, syntax};

pub(crate) struct Plan {
    pub(crate) steps: Vec<Step>,
    pub(crate) output: Option<Source>,
}

pub(crate) struct Step {
    pub(crate) name: String,
    /// The tool it calls. Empty for a step that starts from a kept result.
    pub(crate) tool: String,
    /// The result it starts from, by the id a cut names.
    pub(crate) result: Option<String>,
    pub(crate) read_only: bool,
    pub(crate) each: Option<Source>,
    pub(crate) input: Template,
    /// The names it takes from before it.
    pub(crate) uses: BTreeSet<Arc<str>>,
}

/// A value the plan computes, written as an expression or as JSON with `${…}` in it.
pub(crate) enum Source {
    Expr(Expr),
    Template(Template),
}

impl Source {
    fn read(value: &Value, uses: &mut Uses) -> Result<Self> {
        // A text with both `${` and a backtick can be either: the expression is tried first.
        if let Value::String(text) = value
            && (!text.contains("${") || text.contains('`'))
        {
            match parse(text) {
                Ok(parsed) => return Ok(Self::Expr(uses.add(parsed)?)),
                Err(error) if !text.contains("${") => return Err(error),
                Err(_) => {}
            }
        }
        Ok(Self::Template(Template::read(value, uses, 0)?))
    }

    pub(crate) fn value(&self, eval: &mut Eval<'_>) -> Result<Val> {
        match self {
            Self::Expr(expr) | Self::Template(Template::Whole(expr)) => eval.eval(expr),
            Self::Template(template) => Val::from_json(template.fill(eval)?),
        }
    }

    /// The list a step goes over.
    pub(crate) fn items(&self, eval: &mut Eval<'_>) -> Result<Vec<Val>> {
        match self {
            Self::Expr(expr) | Self::Template(Template::Whole(expr)) => eval.listed(expr),
            Self::Template(template) => match Val::from_json(template.fill(eval)?)? {
                Val::List(list) => Ok(list.items.clone()),
                other => super::wrong(format!("`each` is {}, not a list", other.kind())),
            },
        }
    }
}

/// `error` with the step it is in, so the model knows which to write again.
fn at<T>(step: &str, what: &str, result: Result<T>) -> std::result::Result<T, String> {
    result.map_err(|error| format!("step `{step}`, `{what}`: {error}"))
}

pub(crate) fn read(
    input: &Value,
    calls: &dyn Calls,
    kept: &Names,
    limits: &Limits,
) -> std::result::Result<Plan, String> {
    let no_steps = Vec::new();
    let given = match &input["steps"] {
        Value::Array(steps) => steps,
        Value::Null if !input["output"].is_null() => &no_steps,
        _ => return Err("`steps` is required: a list of {as, call, input}".to_owned()),
    };
    if given.len() > limits.steps {
        return Err(format!("a plan has at most {} steps", limits.steps));
    }
    let mut known: BTreeSet<Arc<str>> = kept.keys().cloned().collect();
    let mut own: BTreeSet<String> = BTreeSet::new();
    let mut steps = Vec::with_capacity(given.len());
    for (number, step) in given.iter().enumerate() {
        let name = match &step["as"] {
            Value::Null => format!("s{}", number + 1),
            Value::String(name) => name.clone(),
            _ => return Err(format!("step {}: `as` is a name", number + 1)),
        };
        let plain = name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            && name.len() <= 64;
        if !plain || OWNED.contains(&name.as_str()) {
            return Err(format!(
                "step {}: `as` is a name of letters, digits and _, and none of the language's own",
                number + 1
            ));
        }
        let step = one(step, &name, calls, &known)?;
        if !own.insert(name.clone()) {
            return Err(format!("two steps are called `{name}`"));
        }
        known.insert(Arc::from(name));
        steps.push(step);
    }
    let output = match &input["output"] {
        Value::Null => None,
        given => {
            let mut uses = Uses::default();
            let source = Source::read(given, &mut uses).map_err(|e| format!("`output`: {e}"))?;
            check_names("`output`", &uses.names, &known)?;
            Some(source)
        }
    };
    Ok(Plan { steps, output })
}

fn one(
    step: &Value,
    name: &str,
    calls: &dyn Calls,
    known: &BTreeSet<Arc<str>>,
) -> std::result::Result<Step, String> {
    let result = match &step["result"] {
        Value::Null => None,
        Value::String(id) => Some(id.trim().to_owned()),
        Value::Number(id) => Some(id.to_string()),
        _ => return Err(format!("step `{name}`: `result` is the id a cut names")),
    };
    if result.is_some() {
        if ["call", "each", "input"]
            .iter()
            .any(|key| !step[*key].is_null())
        {
            return Err(format!(
                "step `{name}`: one with `result` calls nothing, so it has no call, each or input"
            ));
        }
        return Ok(Step {
            name: name.to_owned(),
            tool: String::new(),
            result,
            read_only: true,
            each: None,
            input: Template::Plain(Value::Null),
            uses: BTreeSet::new(),
        });
    }
    let Some(tool) = step["call"].as_str() else {
        return Err(format!("step `{name}`: `call` is required: a tool's name"));
    };
    let (read_only, required) = match calls.find(tool) {
        Found::Ready {
            read_only,
            required,
        } => (read_only, required),
        Found::Not(why) => return Err(format!("step `{name}`: {why}")),
    };
    let mut uses = Uses::default();
    let each = match &step["each"] {
        Value::Null => None,
        given => Some(at(name, "each", Source::read(given, &mut uses))?),
    };
    check_names(&format!("step `{name}`, `each`"), &uses.names, known)?;
    let empty = Value::Object(serde_json::Map::new());
    let given = match &step["input"] {
        Value::Null => &empty,
        given => given,
    };
    if !given.is_object() && !given.as_str().is_some_and(|text| text.starts_with("${")) {
        return Err(format!("step `{name}`: `input` is an object"));
    }
    if let Some(fields) = given.as_object()
        && let Some(missing) = required.iter().find(|key| !fields.contains_key(*key))
    {
        return Err(format!(
            "step `{name}`: `input` has no `{missing}`. {}",
            calls.signature(tool)
        ));
    }
    let mut inside = Uses::default();
    let input = at(name, "input", Template::read(given, &mut inside, 0))?;
    if each.is_some() {
        inside.names.remove("item");
        inside.names.remove("index");
    } else if inside.names.contains("item") || inside.names.contains("index") {
        return Err(format!(
            "step `{name}`: `item` is only there in a step with `each`"
        ));
    }
    check_names(&format!("step `{name}`, `input`"), &inside.names, known)?;
    let mut uses = uses.names;
    uses.extend(inside.names);
    Ok(Step {
        name: name.to_owned(),
        tool: tool.to_owned(),
        result: None,
        read_only,
        each,
        input,
        uses,
    })
}

fn check_names(
    place: &str,
    uses: &BTreeSet<Arc<str>>,
    known: &BTreeSet<Arc<str>>,
) -> std::result::Result<(), String> {
    let Some(name) = uses.iter().find(|name| !known.contains(*name)) else {
        return Ok(());
    };
    let known: Vec<&str> = known.iter().take(24).map(|name| &**name).collect();
    let has = if known.is_empty() {
        "nothing is kept yet".to_owned()
    } else {
        format!("known here: {}", known.join(", "))
    };
    Err(syntax::<()>(format!(
        "{place}: there is no `{name}`; {has}. In a text, `$${{` writes `${{`"
    ))
    .map_or_else(|e| e.to_string(), |()| String::new()))
}
