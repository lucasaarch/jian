//! Tools that reach the model only once a call loaded them: which form a model takes them in,
//! and what each form sends.
//!
//! A provider reads a request from its cache as far as it is, byte for byte, one it has seen, and
//! the tools come first: a list that grows makes it pay for the whole conversation again. Claude
//! and the newer GPTs can be given a definition *inside* the conversation instead, where it costs
//! only itself. The rest are sent the list as it is now, which breaks the cache once per load.

use std::collections::HashSet;

use serde_json::Value;

use crate::{EXAMPLES, Part, Request, ToolSpec};

/// Anthropic refuses a request with more deferred tools than this.
const MAX_DEFERRED: usize = 10_000;

/// How a request says what was loaded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Form {
    /// Every tool is sent, the hidden ones marked `defer_loading`; the result of the call that
    /// loaded one is a reference to it (Anthropic).
    Reference,
    /// The hidden ones are not sent; their definitions follow the result of the call that loaded
    /// them (OpenAI's `additional_tools`).
    Append,
    /// The list is what is loaded now.
    Narrow,
}

/// The form for a Claude. Deferred tools are read by 4.5 and newer; an id that names no version
/// (a proxy's alias) is taken for one that refuses them.
pub(crate) fn claude(request: &Request) -> Form {
    let deferred = &request.params.on_demand.deferred;
    if newest_claude(request)
        && !deferred.is_empty()
        && deferred.len() <= MAX_DEFERRED
        // All of them deferred is refused.
        && request.tools.iter().any(|tool| !deferred.contains(&tool.name))
    {
        Form::Reference
    } else {
        Form::Narrow
    }
}

/// The form for an OpenAI model. `official` is whether the request goes to OpenAI itself: a
/// server that only speaks like it may drop an item it does not know without a word, and the
/// model would be told of tools it was never given.
pub(crate) fn gpt(request: &Request, official: bool) -> Form {
    if official && !request.params.plain && gpt_version(&request.model) >= Some((5, 4)) {
        Form::Append
    } else {
        Form::Narrow
    }
}

/// Whether this Claude may be sent what only 4.5 and newer read: deferred tools and tool
/// examples. Neither needs a beta header.
pub(crate) fn newest_claude(request: &Request) -> bool {
    !request.params.plain && claude_version(&request.model) >= (4, 5)
}

/// The version in a Claude's id, (0, 0) when it has none.
pub(crate) fn claude_version(model: &str) -> (u32, u32) {
    let mut numbers = model
        .split('-')
        .filter_map(|word| word.parse::<u32>().ok())
        // A date at the end is no version.
        .filter(|number| *number < 1_000);
    let major = numbers.next().unwrap_or(0);
    (major, numbers.next().unwrap_or(0))
}

/// The version in a GPT's id (`gpt-5.4-mini`), `None` for a model named another way.
pub(crate) fn gpt_version(model: &str) -> Option<(u32, u32)> {
    let version = model.strip_prefix("gpt-")?.split('-').next()?;
    let (major, minor) = version.split_once('.').unwrap_or((version, "0"));
    Some((major.parse().ok()?, minor.parse().ok()?))
}

fn is_deferred(request: &Request, name: &str) -> bool {
    request.params.on_demand.deferred.iter().any(|d| d == name)
}

/// The tools the request's list holds, in order, each with whether it is sent as deferred.
pub(crate) fn listed(request: &Request, form: Form) -> Vec<(&ToolSpec, bool)> {
    // Most requests of a run name hundreds of tools: a set, not a search per tool.
    let hidden: HashSet<&str> = request
        .params
        .on_demand
        .deferred
        .iter()
        .map(String::as_str)
        .collect();
    let (later, first): (Vec<&ToolSpec>, Vec<&ToolSpec>) = request
        .tools
        .iter()
        .partition(|tool| hidden.contains(tool.name.as_str()));
    let mut out: Vec<(&ToolSpec, bool)> = first.into_iter().map(|tool| (tool, false)).collect();
    match form {
        Form::Reference => out.extend(later.into_iter().map(|tool| (tool, true))),
        Form::Append => {}
        Form::Narrow => {
            // In the order the messages say it, so that a later load only adds to the end.
            let mut seen = HashSet::new();
            let results = request.messages.iter().flat_map(|message| &message.parts);
            for part in results {
                if let Part::ToolResult { id, .. } = part {
                    for tool in loaded_by(request, id) {
                        if seen.insert(tool.name.as_str()) {
                            out.push((tool, false));
                        }
                    }
                }
            }
        }
    }
    out
}

/// The hidden tools the call `id` brought in. One that is not hidden, or not of this request, is
/// left out: a provider refuses a reference to a tool it was not sent.
pub(crate) fn loaded_by<'a>(request: &'a Request, id: &str) -> Vec<&'a ToolSpec> {
    request
        .params
        .on_demand
        .loads
        .iter()
        .filter(|load| load.call == id)
        .flat_map(|load| &load.tools)
        .filter(|name| is_deferred(request, name))
        .filter_map(|name| request.tools.iter().find(|tool| tool.name == *name))
        .collect()
}

/// The schema as a provider reads it: without the examples, which are not JSON Schema.
pub(crate) fn schema(tool: &ToolSpec) -> Value {
    let mut schema = tool.input_schema.clone();
    if let Some(map) = schema.as_object_mut() {
        map.remove(EXAMPLES);
    }
    schema
}

/// The tool's example inputs, when it has any.
pub(crate) fn examples(tool: &ToolSpec) -> Option<&Value> {
    tool.input_schema
        .get(EXAMPLES)
        .filter(|list| list.as_array().is_some_and(|list| !list.is_empty()))
}
