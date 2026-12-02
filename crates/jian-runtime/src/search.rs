//! Finding a tool by what it does: BM25 over the words of its name, its family, its description
//! and its arguments, each field with its own weight. A word counts once, for the heaviest field
//! it is in: a tool is not more about Acme for saying so three times.
//!
//! A plugin may declare words a tool is also looked for by; the runtime has no synonyms of its
//! own, so a word that no tool says or declares matches only itself.
//!
//! A model asks in words ("create a task") and a server names its tools its own way
//! (`createTask`, `tasks.create`): everything is broken into the same lower-case words, and a
//! word is also found by its beginning.

use std::collections::BTreeMap;

use jian_llm::ToolSpec;
use serde_json::Value;

use crate::tool::Family;

const NAME: f64 = 4.0;
const FAMILY: f64 = 2.0;
/// What a plugin declares a tool may be looked for by: it chose them, so they weigh as much as
/// the family.
const KEYWORDS: f64 = 2.0;
const DESCRIPTION: f64 = 1.0;
const ARGUMENTS: f64 = 0.5;

/// How fast a word repeated in a tool stops counting for more.
const K1: f64 = 1.2;
/// How much a long tool is held against it. Low: a longer description is a better one.
const B: f64 = 0.4;
/// What a word that is only the beginning of another is worth beside the word itself.
const BEGINNING: f64 = 0.8;
/// A shorter word is the beginning of too many.
const MIN_BEGINNING: usize = 4;
/// How deep the arguments are read: a server may nest them without end.
const MAX_DEPTH: usize = 4;

const STOPWORDS: [&str; 24] = [
    "an", "the", "to", "of", "in", "on", "for", "and", "or", "with", "my", "me", "it", "is", "as",
    "at", "by", "from", "this", "that", "tool", "tools", "want", "need",
];

struct Document {
    /// Each word with the weight of the heaviest field it is in.
    words: BTreeMap<String, f64>,
    length: f64,
    name: String,
}

/// The words of every tool of a run, ready to be searched.
pub(crate) struct Index {
    documents: Vec<Document>,
    average: f64,
}

impl Index {
    pub(crate) fn new<'a>(
        tools: impl Iterator<Item = (&'a ToolSpec, &'a Family, &'a [&'static str])>,
    ) -> Self {
        let documents: Vec<Document> = tools
            .map(|(spec, family, keywords)| document(spec, family, keywords))
            .collect();
        let total: f64 = documents.iter().map(|document| document.length).sum();
        Self {
            average: total / documents.len().max(1) as f64,
            documents,
        }
    }

    /// The tools that share a word with `query`, by their place in the list the index was made
    /// of, the best first; equal ones by name, so the order never depends on anything else.
    pub(crate) fn rank(&self, query: &str) -> Vec<(usize, f64)> {
        let mut wanted = words(query, false);
        wanted.sort();
        wanted.dedup();
        let mut scores = vec![0.0; self.documents.len()];
        for word in &wanted {
            let found: Vec<f64> = self
                .documents
                .iter()
                .map(|document| {
                    let each = document.words.iter();
                    each.map(|(own, weight)| weight * alike(own, word))
                        .fold(0.0, f64::max)
                })
                .collect();
            let holding = found.iter().filter(|found| **found > 0.0).count() as f64;
            let all = self.documents.len() as f64;
            let rarity = (1.0 + (all - holding + 0.5) / (holding + 0.5)).ln();
            for ((score, found), document) in scores.iter_mut().zip(found).zip(&self.documents) {
                if found > 0.0 {
                    let size = document.length / self.average.max(1.0);
                    *score += rarity * found * (K1 + 1.0) / (found + K1 * (1.0 - B + B * size));
                }
            }
        }
        let mut ranked: Vec<(usize, f64)> = scores
            .into_iter()
            .enumerate()
            .filter(|(_, score)| *score > 0.0)
            .collect();
        ranked.sort_by(|(a, x), (b, y)| {
            y.total_cmp(x)
                .then_with(|| self.documents[*a].name.cmp(&self.documents[*b].name))
        });
        ranked
    }
}

fn document(spec: &ToolSpec, family: &Family, keywords: &[&str]) -> Document {
    let mut all: BTreeMap<String, f64> = BTreeMap::new();
    let mut add = |text: &str, weight: f64| {
        for word in words(text, weight >= NAME) {
            let held = all.entry(word).or_insert(weight);
            *held = held.max(weight);
        }
    };
    match family {
        // `plugin__account__tool`: what is before the tool's own name is the family's.
        Family::Account(label) => {
            add(spec.name.splitn(3, "__").last().unwrap_or_default(), NAME);
            add(label, FAMILY);
        }
        Family::Group { name, words } => {
            add(&spec.name, NAME);
            add(name, FAMILY);
            add(words, FAMILY);
        }
        Family::Core => add(&spec.name, NAME),
    }
    for keyword in keywords {
        add(keyword, KEYWORDS);
    }
    add(&spec.description, DESCRIPTION);
    arguments(&spec.input_schema, MAX_DEPTH, &mut |text| {
        add(text, ARGUMENTS);
    });
    Document {
        length: all.values().sum(),
        words: all,
        name: spec.name.clone(),
    }
}

fn arguments(schema: &Value, depth: usize, add: &mut impl FnMut(&str)) {
    if depth == 0 {
        return;
    }
    if let Some(properties) = schema.get("properties").and_then(Value::as_object) {
        for (name, value) in properties {
            add(name);
            if let Some(text) = value.get("description").and_then(Value::as_str) {
                add(text);
            }
            arguments(value, depth - 1, add);
        }
    }
    if let Some(items) = schema.get("items") {
        arguments(items, depth - 1, add);
    }
}

/// The words of a text: `createTask`, `create_task` and "Create task" are the same two. One
/// that opens with a capital is a name in prose (`Acme`) and stays whole, except in a tool's
/// own name, where it is one more way to write it (`CreateTask`).
fn words(text: &str, names: bool) -> Vec<String> {
    let mut out = Vec::new();
    for run in text.split(|c: char| !c.is_alphanumeric()) {
        let splits = names || run.starts_with(char::is_lowercase);
        let mut word = String::new();
        let mut lower_before = false;
        for c in run.chars() {
            if splits && c.is_uppercase() && lower_before {
                out.push(std::mem::take(&mut word));
            }
            lower_before = !c.is_uppercase();
            word.extend(c.to_lowercase());
        }
        out.push(word);
    }
    out.into_iter()
        .filter(|word| word.chars().count() > 1 && !STOPWORDS.contains(&word.as_str()))
        .collect()
}

/// How much of `asked` a tool's word is: itself, or one the beginning of the other.
fn alike(own: &str, asked: &str) -> f64 {
    if own == asked {
        return 1.0;
    }
    let (short, long) = if own.len() < asked.len() {
        (own, asked)
    } else {
        (asked, own)
    };
    if short.chars().count() >= MIN_BEGINNING && long.starts_with(short) {
        BEGINNING
    } else {
        0.0
    }
}
