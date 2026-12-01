//! `doing`: a few words the model writes in a call on what the call is for, shown to people while it
//! runs. It is a field of the call the model makes anyway, so knowing what an agent is at costs no
//! call of its own. The tool never sees it, nothing keeps it, and no decision is made by it.

use jian_llm::{EXAMPLES, ToolCall, ToolSpec};
use serde_json::{Value, json};

use crate::tool::Family;

const DOING: &str = "doing";
/// The most of it that is told, in characters.
const MAX_CHARS: usize = 80;
/// What an example says it is for. The words are the model's, so it is only their shape.
const SAMPLE: &str = "Making the change everywhere";

/// The tools of Jian's own whose calls take time, or begin something that does. What the others do
/// is over before it could be read.
const TELLING: [&str; 13] = [
    "shell",
    "run_script",
    "read_file",
    "list_directory",
    "find_files",
    "search_files",
    "edit_file",
    "write_file",
    "apply_patch",
    "spawn_subagent",
    "create_artifact",
    "update_artifact",
    "use_tools",
];

/// What the model is told of it, in a run that has a tool that takes it.
pub(crate) const TOLD: &str = "Where a tool takes `doing`, write there in two to six words, in the \
     language of the conversation, what that call is for, as people read it while it runs: \
     \"Analyzing EC2 costs\".";

/// Whether calls of the tool say what they are for. Not where `doing` is something of its own.
pub(crate) fn tells(name: &str, family: &Family, schema: &Value) -> bool {
    let slow = TELLING.contains(&name)
        || name.starts_with("browser_")
        || matches!(family, Family::Account(_));
    let properties = schema["properties"].as_object();
    slow && schema["type"] == "object" && properties.is_some_and(|all| !all.contains_key(DOING))
}

/// The tool as a request carries it, with the field.
pub(crate) fn with_doing(mut spec: ToolSpec) -> ToolSpec {
    spec.input_schema["properties"][DOING] = json!({ "type": "string" });
    match spec.input_schema["required"].as_array_mut() {
        Some(required) => required.push(json!(DOING)),
        None => spec.input_schema["required"] = json!([DOING]),
    }
    // A provider refuses the whole request over an example without a field that is required.
    let examples = spec.input_schema.get_mut(EXAMPLES);
    for example in examples.and_then(Value::as_array_mut).into_iter().flatten() {
        example[DOING] = json!(SAMPLE);
    }
    spec
}

/// The call as its tool is given it, and what it is for.
pub(crate) fn apart(call: &ToolCall) -> (ToolCall, Option<String>) {
    let mut call = call.clone();
    let said = call
        .input
        .as_object_mut()
        .and_then(|input| input.remove(DOING));
    let said = said.as_ref().and_then(Value::as_str).unwrap_or_default();
    let line = said.lines().next().unwrap_or_default();
    let line = line.trim().trim_end_matches(['.', '…']);
    let shown: String = line
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_CHARS)
        .collect();
    (call, (!shown.is_empty()).then_some(shown))
}
