//! A tool in one line: for a model that has to know how a tool is called without being sent all
//! there is to read of it.

use std::collections::BTreeSet;

use jian_llm::ToolSpec;
use serde_json::Value;

/// The most of a tool's description a signature carries, in characters.
const SIGNATURE_CHARS: usize = 160;
/// How deep the arguments of a signature are written out.
const SIGNATURE_DEPTH: usize = 2;
/// The most values of an `enum` a signature spells out.
const SIGNATURE_VALUES: usize = 8;

/// A tool in one line: its name, its arguments with their types, and the first sentence about it.
/// An argument the schema does not require has a `?`, unless the schema requires none at all,
/// which is how the tools that leave it unsaid look.
pub(crate) fn signature(spec: &ToolSpec) -> String {
    let arguments = fields(&spec.input_schema, SIGNATURE_DEPTH).unwrap_or_default();
    let line = one_line(&spec.description);
    let first = line
        .split_once(". ")
        .map_or(line.as_str(), |(first, _)| first);
    let about: String = first
        .trim_end_matches('.')
        .chars()
        .take(SIGNATURE_CHARS)
        .collect();
    let name = &spec.name;
    if about.is_empty() {
        format!("{name}({arguments})")
    } else {
        format!("{name}({arguments}): {about}")
    }
}

/// A server's text may hold anything; a line stays a line.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn fields(schema: &Value, depth: usize) -> Option<String> {
    let properties = schema.get("properties")?.as_object()?;
    let required: Vec<&str> = schema
        .get("required")
        .and_then(Value::as_array)
        .map_or_else(Vec::new, |list| {
            list.iter().filter_map(Value::as_str).collect()
        });
    let written: BTreeSet<&str> = required.iter().copied().collect();
    let first = required
        .iter()
        .filter_map(|name| properties.get_key_value(*name));
    let rest = properties
        .iter()
        .filter(|(name, _)| !written.contains(name.as_str()));
    let all = first.map(|pair| (pair, "")).chain(rest.map(|pair| {
        let mark = if required.is_empty() { "" } else { "?" };
        (pair, mark)
    }));
    let list: Vec<String> = all
        .map(|((name, value), mark)| format!("{}{mark}: {}", one_line(name), kind(value, depth)))
        .collect();
    Some(list.join(", "))
}

fn kind(schema: &Value, depth: usize) -> String {
    if let Some(values) = schema.get("enum").and_then(Value::as_array)
        && values.len() <= SIGNATURE_VALUES
    {
        return values
            .iter()
            .map(|value| one_line(&value.to_string()))
            .collect::<Vec<_>>()
            .join("|");
    }
    let name = match schema.get("type") {
        Some(Value::String(one)) => one.as_str(),
        Some(Value::Array(many)) => many.first().and_then(Value::as_str).unwrap_or("any"),
        _ if schema.get("properties").is_some() => "object",
        _ if schema.get("enum").is_some() => "string",
        _ => "any",
    };
    match name {
        "array" => {
            let item = schema
                .get("items")
                .map_or_else(|| "any".to_owned(), |i| kind(i, depth));
            format!("{item}[]")
        }
        "object" if depth > 1 => match fields(schema, depth - 1) {
            Some(inner) if !inner.is_empty() => format!("{{{inner}}}"),
            _ => "object".to_owned(),
        },
        other => one_line(other),
    }
}
