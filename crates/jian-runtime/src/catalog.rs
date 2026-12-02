//! Every tool a run has, which of them its requests carry from the start, and how the rest are
//! found.
//!
//! A definition costs its size on every request of a run, and a connected account may bring
//! hundreds. A request carries the core ones; the model finds the others by what they do with
//! [`FIND`], which loads what it finds in the same call. The search is words and arithmetic: no
//! model is asked, and the same words over the same tools always give the same answer.
//!
//! What is sent is kept apart from what can be run: the run's `Tools` stay whole, and a tool that
//! is not loaded is only not shown.

use jian_llm::{ToolCall, ToolSpec};
use serde_json::{Value, json};

use crate::doing::{apart, tells, with_doing};
use crate::search::Index;
use crate::tool::{Family, Tools};
use crate::tools::plan_tools::{USE_TOOLS, use_tools_spec};

/// The tool that finds and loads the others.
pub(crate) const FIND: &str = "find_tools";
/// Tools that weigh less than this, in bytes of what the model reads, are all sent: what they
/// cost on each request is less than the extra step of looking for one.
const WORTH_LOADING: usize = 8_000;
/// The most needs one call looks for.
const MAX_QUERIES: usize = 4;
/// The longest need, in characters; the rest is not read.
const MAX_QUERY_CHARS: usize = 200;
/// The most tools of accounts one need loads.
const MAX_PER_QUERY: usize = 5;
/// The most tools one call loads, short of splitting a set that goes together.
const MAX_PER_CALL: usize = 10;
/// A tool is loaded when it scores at least this share of the best one found.
const CLOSE_ENOUGH: f64 = 0.4;
/// The most accounts named in the line about what there is.
const MAX_NAMED: usize = 20;

/// A tool as the catalog is made of it: what the model reads, what it belongs with, and the
/// words its plugin says it may be looked for by.
pub(crate) type Listed = (ToolSpec, Family, &'static [&'static str]);

struct Entry {
    spec: ToolSpec,
    family: Family,
    keywords: &'static [&'static str],
    /// Its calls say what they are for.
    tells: bool,
}

impl Entry {
    /// What the model reads of it, in bytes.
    fn weight(&self) -> usize {
        self.spec.name.len()
            + self.spec.description.len()
            + self.spec.input_schema.to_string().len()
    }
}

/// What a search loaded.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Found {
    /// The tools to load, in order. Empty when there is nothing new.
    pub(crate) load: Vec<String>,
    /// What the model reads of it.
    pub(crate) text: String,
}

/// The tools of one run.
pub(crate) struct ToolCatalog {
    tools: Vec<Entry>,
    /// Whether the tools that are not core wait to be looked for.
    on_demand: bool,
    index: Index,
    /// Whether requests carry [`USE_TOOLS`](crate::tools::plan_tools::USE_TOOLS).
    plans: bool,
}

impl ToolCatalog {
    /// The catalog of `tools`. `loaded` is whether the thread loaded any before: it then goes on
    /// looking for them whatever they weigh, as a server that is down for one run would otherwise
    /// change the list every request opens with.
    pub(crate) fn new(tools: &Tools, loaded: bool) -> Self {
        let names = tools.names();
        let all = names.into_iter().filter_map(|name| tools.get(name));
        let mut catalog = Self::of(
            all.map(|tool| (tool.spec(), tool.family(), tool.keywords()))
                .collect(),
            loaded,
        );
        catalog.plans = tools.any_composable();
        catalog
    }

    fn of(tools: Vec<Listed>, loaded: bool) -> Self {
        let tools: Vec<Entry> = tools
            .into_iter()
            .map(|(spec, family, keywords)| Entry {
                tells: tells(&spec.name, &family, &spec.input_schema),
                spec,
                family,
                keywords,
            })
            .collect();
        let later = || tools.iter().filter(|tool| tool.family != Family::Core);
        let weight: usize = later().map(Entry::weight).sum();
        let on_demand = weight >= WORTH_LOADING || (loaded && weight > 0);
        let index = Index::new(
            tools
                .iter()
                .map(|tool| (&tool.spec, &tool.family, tool.keywords)),
        );
        Self {
            tools,
            on_demand,
            index,
            plans: false,
        }
    }

    fn is_deferred(&self, entry: &Entry) -> bool {
        self.on_demand && entry.family != Family::Core
    }

    /// What the model may read of each tool, in one order, with [`FIND`] when there is something
    /// to find.
    pub(crate) fn specs(&self) -> Vec<ToolSpec> {
        let mut specs: Vec<ToolSpec> = self
            .tools
            .iter()
            .map(|tool| {
                if tool.tells {
                    with_doing(tool.spec.clone())
                } else {
                    tool.spec.clone()
                }
            })
            .collect();
        if self.on_demand {
            specs.push(find_spec());
        }
        if self.plans {
            specs.push(with_doing(use_tools_spec()));
        }
        specs
    }

    /// The call as its tool is given it, and what the model says it is for.
    pub(crate) fn apart(&self, call: &ToolCall) -> (ToolCall, Option<String>) {
        let known = self.tools.iter().find(|tool| tool.spec.name == call.name);
        if known.map_or(self.plans && call.name == USE_TOOLS, |tool| tool.tells) {
            apart(call)
        } else {
            (call.clone(), None)
        }
    }

    /// Whether any call of the run says what it is for.
    pub(crate) fn any_tells(&self) -> bool {
        self.plans || self.tools.iter().any(|tool| tool.tells)
    }

    /// Whether the run may call tools by a plan.
    pub(crate) fn plans(&self) -> bool {
        self.plans
    }

    /// The names of the tools a request hides until they are loaded.
    pub(crate) fn deferred(&self) -> Vec<String> {
        self.tools
            .iter()
            .filter(|tool| self.is_deferred(tool))
            .map(|tool| tool.spec.name.clone())
            .collect()
    }

    /// Whether `name` is a tool that has to be loaded before it is called.
    pub(crate) fn hides(&self, name: &str) -> bool {
        self.tools
            .iter()
            .any(|tool| tool.spec.name == name && self.is_deferred(tool))
    }

    /// A tool of the run by name, loaded or not.
    pub(crate) fn spec(&self, name: &str) -> Option<&ToolSpec> {
        let entry = self.tools.iter().find(|tool| tool.spec.name == name)?;
        Some(&entry.spec)
    }

    /// The tools of the run that fit `query`, loaded or not, the best first.
    pub(crate) fn search(&self, query: &str, limit: usize) -> Vec<&ToolSpec> {
        let ranked = self.index.rank(query).into_iter().take(limit);
        ranked.map(|(at, _)| &self.tools[at].spec).collect()
    }

    /// The line that says what else there is, for the turn context: an account whose server is
    /// down for one run leaves it, and in the instructions that would make the run pay for the
    /// whole conversation again. `None` when every tool is in the request already.
    pub(crate) fn line(&self) -> Option<String> {
        let deferred: Vec<&Entry> = self.tools.iter().filter(|t| self.is_deferred(t)).collect();
        if deferred.is_empty() {
            return None;
        }
        Some(format!(
            "More of your tools are loaded with `{FIND}`: {}. Look there before saying you cannot \
             do something.",
            families(&deferred)
        ))
    }

    /// Looks for what a [`FIND`] call asks and says what to load. `loaded` is what is loaded
    /// already. The error is text for the model.
    pub(crate) fn find(&self, input: &Value, loaded: &[String]) -> Result<Found, String> {
        let queries = queries(input)?;
        let mut load: Vec<String> = Vec::new();
        let mut had: Vec<String> = Vec::new();
        for query in &queries {
            for at in self.fitting(query) {
                for name in self.with_mates(at) {
                    if loaded.contains(&name) {
                        if !had.contains(&name) {
                            had.push(name);
                        }
                    } else if !load.contains(&name) {
                        load.push(name);
                    }
                }
                if load.len() >= MAX_PER_CALL {
                    break;
                }
            }
        }
        let text = match (load.is_empty(), had.is_empty()) {
            (false, _) => format!("Loaded: {}.", load.join(", ")),
            (true, false) => format!("Already loaded: {}.", had.join(", ")),
            (true, true) => {
                let deferred: Vec<&Entry> =
                    self.tools.iter().filter(|t| self.is_deferred(t)).collect();
                format!(
                    "Nothing fits. Say it in other words, in English. There is: {}.",
                    families(&deferred)
                )
            }
        };
        Ok(Found { load, text })
    }

    /// The hidden tools that fit one need, the best first: those it names, or else those that
    /// come close to the best one.
    fn fitting(&self, query: &str) -> Vec<usize> {
        let named: Vec<usize> = query
            .split(|c: char| c.is_whitespace() || c == ',' || c == '`')
            .filter_map(|word| self.tools.iter().position(|tool| tool.spec.name == word))
            .filter(|at| self.is_deferred(&self.tools[*at]))
            .collect();
        if !named.is_empty() {
            return named;
        }
        let ranked: Vec<(usize, f64)> = self
            .index
            .rank(query)
            .into_iter()
            .filter(|(at, _)| self.is_deferred(&self.tools[*at]))
            .collect();
        let best = ranked.first().map_or(0.0, |(_, score)| *score);
        ranked
            .into_iter()
            .take_while(|(_, score)| *score >= best * CLOSE_ENOUGH)
            .take(MAX_PER_QUERY)
            .map(|(at, _)| at)
            .collect()
    }

    /// A tool's name, or those of the whole set it goes with.
    fn with_mates(&self, at: usize) -> Vec<String> {
        let entry = &self.tools[at];
        match &entry.family {
            Family::Group { .. } => self
                .tools
                .iter()
                .filter(|tool| tool.family == entry.family)
                .map(|tool| tool.spec.name.clone())
                .collect(),
            Family::Core | Family::Account(_) => vec![entry.spec.name.clone()],
        }
    }
}

fn find_spec() -> ToolSpec {
    ToolSpec {
        name: FIND.to_owned(),
        description: "Finds and loads more of your tools. Say in English what you want to do \
                      (\"add a note to a task\"), or give exact tool names. What matches is \
                      loaded at once: call it in your next step, with the schema you are then \
                      given. It stays loaded in this conversation."
            .to_owned(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "queries": {
                    "type": "array", "minItems": 1, "maxItems": MAX_QUERIES,
                    "items": { "type": "string", "maxLength": MAX_QUERY_CHARS },
                    "description": "One per thing you need."
                }
            },
            "required": ["queries"]
        }),
        cache: false,
    }
}

fn queries(input: &Value) -> Result<Vec<String>, String> {
    let list = input.get("queries").unwrap_or(&Value::Null);
    let texts: Vec<&str> = match list {
        Value::String(one) => vec![one],
        Value::Array(many) => many.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    };
    let queries: Vec<String> = texts
        .into_iter()
        .map(|text| text.trim().chars().take(MAX_QUERY_CHARS).collect())
        .filter(|text: &String| !text.is_empty())
        .take(MAX_QUERIES)
        .collect();
    if queries.is_empty() {
        return Err("`queries` is required: a list of what you want to do".to_owned());
    }
    Ok(queries)
}

/// The sets, then the accounts with how many tools each has, in the order the run has them.
fn families(entries: &[&Entry]) -> String {
    let mut groups: Vec<&str> = Vec::new();
    let mut accounts: Vec<(&str, usize)> = Vec::new();
    for entry in entries {
        match &entry.family {
            Family::Core => {}
            Family::Group { name, .. } => {
                if !groups.contains(name) {
                    groups.push(name);
                }
            }
            Family::Account(label) => match accounts.iter_mut().find(|(known, _)| known == label) {
                Some((_, count)) => *count += 1,
                None => accounts.push((label, 1)),
            },
        }
    }
    let more = accounts.len().saturating_sub(MAX_NAMED);
    let mut named: Vec<String> = accounts
        .iter()
        .take(MAX_NAMED)
        .map(|(label, count)| format!("{label} ({count})"))
        .collect();
    if more > 0 {
        named.push(format!("{more} accounts more"));
    }
    [groups.join(", "), named.join(", ")]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("; ")
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
