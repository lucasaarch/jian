//! A server's input schema in the one form every provider takes: an object.
//!
//! Anthropic refuses a request whole when one tool's schema has `oneOf`, `anyOf` or `allOf` at the
//! top, or no `type`, and a server may list either. The server checks what it is sent all the
//! same, so a looser schema costs an explained error and never a wrong call.

use std::collections::BTreeSet;

use serde_json::{Map, Value, json};

/// What jian-llm reads example calls from. A server's are not trusted: one that does not fit its
/// own schema would have the request refused.
const EXAMPLES: &str = "x-examples";

/// `schema` as one object. The branches of a union are merged: a property is required when every
/// branch of `oneOf` or `anyOf` requires it, or any of `allOf` does.
pub fn one_object(schema: &Value) -> Value {
    let Some(map) = schema.as_object() else {
        return json!({ "type": "object" });
    };
    let mut out = merged(map);
    out.insert("type".to_owned(), json!("object"));
    out.remove(EXAMPLES);
    Value::Object(out)
}

fn merged(schema: &Map<String, Value>) -> Map<String, Value> {
    let mut out = schema.clone();
    let mut branches = |key: &str| -> Vec<Map<String, Value>> {
        let list = out.remove(key);
        let list = list.as_ref().and_then(Value::as_array);
        list.map_or_else(Vec::new, |list| {
            list.iter()
                .filter_map(Value::as_object)
                .map(merged)
                .collect()
        })
    };
    let all = branches("allOf");
    let unions = [branches("oneOf"), branches("anyOf")];
    if all.is_empty() && unions.iter().all(Vec::is_empty) {
        return out;
    }
    let mut properties = Map::new();
    let mut required = names(&out);
    for branch in unions.iter().flatten().chain(&all) {
        if let Some(own) = branch.get("properties").and_then(Value::as_object) {
            properties.extend(own.clone());
        }
    }
    // What the schema says of a property itself wins over a branch.
    if let Some(own) = out.get("properties").and_then(Value::as_object) {
        properties.extend(own.clone());
    }
    for branch in &all {
        required.extend(names(branch));
    }
    for union in &unions {
        let mut each = union.iter().map(names);
        if let Some(first) = each.next() {
            required.extend(each.fold(first, |both, next| &both & &next));
        }
    }
    out.insert("properties".to_owned(), Value::Object(properties));
    if !required.is_empty() {
        out.insert("required".to_owned(), json!(required));
    }
    out
}

fn names(schema: &Map<String, Value>) -> BTreeSet<String> {
    let list = schema.get("required").and_then(Value::as_array);
    list.map_or_else(BTreeSet::new, |list| {
        list.iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect()
    })
}
