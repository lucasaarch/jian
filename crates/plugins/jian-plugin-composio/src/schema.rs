//! The JSON Schema subset Jian can pass to its model providers without rewriting constraints.

use std::collections::HashSet;

use regex::RegexBuilder;
use serde_json::{Map, Value};

const MAX_SCHEMA_BYTES: usize = 24 * 1024;
const MAX_DEPTH: usize = 12;

pub(crate) fn adapt(schema: &Value) -> Option<(Value, usize)> {
    let size = schema.to_string().len();
    let root = schema.as_object()?;
    if size > MAX_SCHEMA_BYTES || root.get("type")?.as_str()? != "object" {
        return None;
    }
    let mut schema = checked(root, 0)?;
    schema
        .entry("properties".to_owned())
        .or_insert_with(|| Value::Object(Map::new()));
    Some((Value::Object(schema), size))
}

fn checked(schema: &Map<String, Value>, depth: usize) -> Option<Map<String, Value>> {
    if depth > MAX_DEPTH {
        return None;
    }
    let mut out = Map::new();
    for (key, value) in schema {
        let kept = match key.as_str() {
            "properties" => {
                let properties = value
                    .as_object()?
                    .iter()
                    .map(|(name, property)| {
                        Some((
                            name.clone(),
                            Value::Object(checked(property.as_object()?, depth + 1)?),
                        ))
                    })
                    .collect::<Option<Map<_, _>>>()?;
                Value::Object(properties)
            }
            "items" | "additionalProperties" if value.is_object() => {
                Value::Object(checked(value.as_object()?, depth + 1)?)
            }
            "anyOf" | "oneOf" | "allOf" if depth > 0 => {
                let branches = value.as_array()?;
                if branches.is_empty() {
                    return None;
                }
                Value::Array(
                    branches
                        .iter()
                        .map(|branch| Some(Value::Object(checked(branch.as_object()?, depth + 1)?)))
                        .collect::<Option<Vec<_>>>()?,
                )
            }
            "title" | "description" | "format" if value.is_string() => value.clone(),
            "pattern" if value.as_str().is_some_and(valid_pattern) => value.clone(),
            "type" if valid_type(value) => value.clone(),
            "required" if valid_required(schema, value) => value.clone(),
            "enum" if value.as_array().is_some_and(|options| !options.is_empty()) => value.clone(),
            "default" | "const" => value.clone(),
            "additionalProperties" | "uniqueItems" if value.is_boolean() => value.clone(),
            "minLength" | "maxLength" | "minItems" | "maxItems" | "minProperties"
            | "maxProperties"
                if value.is_u64() =>
            {
                value.clone()
            }
            "minimum" | "maximum" | "exclusiveMinimum" | "exclusiveMaximum"
                if value.is_number() =>
            {
                value.clone()
            }
            "multipleOf" if value.as_f64().is_some_and(|number| number > 0.0) => value.clone(),
            // Example calls are provider extensions and can cause the whole model request to
            // be rejected when they don't match the tool's input schema.
            "examples" | "x-examples" => continue,
            "$schema"
                if depth == 0
                    && matches!(
                        value.as_str(),
                        Some(
                            "https://json-schema.org/draft/2020-12/schema"
                                | "https://json-schema.org/draft/2019-09/schema"
                                | "http://json-schema.org/draft-07/schema#"
                        )
                    ) =>
            {
                continue;
            }
            _ => return None,
        };
        out.insert(key.clone(), kept);
    }
    Some(out)
}

fn valid_pattern(value: &str) -> bool {
    value.len() <= 1024
        && RegexBuilder::new(value)
            .size_limit(64 * 1024)
            .build()
            .is_ok()
}

fn valid_type(value: &Value) -> bool {
    fn name(value: &Value) -> bool {
        matches!(
            value.as_str(),
            Some("array" | "boolean" | "integer" | "null" | "number" | "object" | "string")
        )
    }

    name(value)
        || value
            .as_array()
            .is_some_and(|types| unique_strings(types, name))
}

fn valid_required(schema: &Map<String, Value>, value: &Value) -> bool {
    let Some(names) = value.as_array() else {
        return false;
    };
    names.is_empty()
        || unique_strings(names, |name| {
            name.as_str().is_some_and(|name| {
                schema
                    .get("properties")
                    .and_then(Value::as_object)
                    .is_some_and(|map| map.contains_key(name))
            })
        })
}

fn unique_strings(values: &[Value], valid: impl Fn(&Value) -> bool) -> bool {
    let mut seen = HashSet::new();
    !values.is_empty()
        && values
            .iter()
            .all(|value| valid(value) && value.as_str().is_some_and(|name| seen.insert(name)))
}
