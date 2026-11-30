//! What the model reads of `use_tools`. How it runs is [`crate::plan`].

use jian_llm::ToolSpec;
use serde_json::json;

/// The tool's name.
pub(crate) const USE_TOOLS: &str = "use_tools";

/// The tool, as a request carries it. The same in every run that has it, whatever the run's other
/// tools are: the tool list is the start of what a provider caches.
pub(crate) fn use_tools_spec() -> ToolSpec {
    ToolSpec {
        name: USE_TOOLS.to_owned(),
        description: DESCRIPTION.to_owned(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "steps": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "as": { "type": "string" },
                            "call": { "type": "string" },
                            "each": { "type": "string" },
                            "input": { "type": "object" },
                            "result": { "type": "string" }
                        }
                    }
                },
                "output": { "type": "string" }
            },
            "required": ["steps"]
        }),
        cache: false,
    }
}

const DESCRIPTION: &str = "\
Runs a plan of tool calls and gives back only what you select; the results stay out of the \
conversation. Use it for one call over many items, for calls that feed one another, or to take a \
little out of a large result. For a single short answer, or when you must read a result to decide \
the next call, call the tool itself.
Each step calls one tool and keeps its result, parsed if JSON, under `as`, for later steps and \
later plans. With `each`, a list, it is called once per `item` and keeps the list of results in \
that order: a read that fails leaves {error} there, a write that fails stops the plan. A step with `result`, \
the id a cut result names, starts from the whole of it instead of calling.
`each`, `output` and any `${}` in `input` are JavaScript expressions: const, arrow functions, the \
methods of lists, text and objects, regular expressions. No loops, assignments or Date, and only \
steps call tools.
`output` is all you get back. When you do not know what a tool returns, leave it out: you get the \
shape of each result, and select from it next with `steps: []`.
Example, who spent over the budget of their level:
{\"steps\":[
{\"as\":\"team\",\"call\":\"hr__members\",\"input\":{\"dept\":\"eng\"}},
{\"as\":\"budgets\",\"call\":\"hr__budget\",\"each\":\"[...new Set(team.map(m => m.level))]\",\
\"input\":{\"level\":\"${item}\"}},
{\"as\":\"spent\",\"call\":\"fin__expenses\",\"each\":\"team\",\
\"input\":{\"user\":\"${item.id}\",\"title\":\"Q3 ${item.name}\"}}],
\"output\":\"team.map((m, i) => ({name: m.name, over: spent[i].reduce((s, e) => s + e.amount, 0) - \
budgets.find(b => b.level == m.level).limit})).filter(x => x.over > 0)\"}";

#[cfg(test)]
mod tests {
    use super::*;

    /// It is in every request of every run that has it: what it costs is decided here, and not
    /// found out later.
    #[test]
    fn the_tool_stays_small_and_is_the_same_every_time() {
        let spec = use_tools_spec();
        assert_eq!(spec, use_tools_spec());
        let size = spec.description.len() + spec.input_schema.to_string().len();
        assert!(size < 2_200, "{size} bytes");
    }
}
