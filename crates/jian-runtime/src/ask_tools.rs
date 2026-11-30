//! `ask`: questions the person answers by picking. The run ends on it, and what they pick comes as
//! their next message, so nothing waits and nothing is held meanwhile.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use serde_json::{Value, json};

use crate::tool::{Tool, ToolEnv};

/// The name of the tool.
pub const ASK: &str = "ask";

const MAX_QUESTIONS: usize = 4;
const OPTIONS: std::ops::RangeInclusive<usize> = 2..=6;
const MAX_QUESTION_CHARS: usize = 300;
const MAX_LABEL_CHARS: usize = 80;
const MAX_DETAIL_CHARS: usize = 200;

pub(crate) fn ask_tool() -> Arc<dyn Tool> {
    Arc::new(Ask)
}

/// Whether it is text someone can read, of at most `most` characters.
fn within(text: &Value, most: usize) -> bool {
    text.as_str()
        .is_some_and(|text| !text.trim().is_empty() && text.chars().count() <= most)
}

/// Why these cannot be put to a person, if so.
fn refused(input: &Value) -> Option<String> {
    let questions = input["questions"].as_array().map_or(&[][..], Vec::as_slice);
    if questions.is_empty() || questions.len() > MAX_QUESTIONS {
        return Some(format!("`questions` is a list of 1 to {MAX_QUESTIONS}"));
    }
    for asked in questions {
        if !within(&asked["question"], MAX_QUESTION_CHARS) {
            return Some(format!(
                "a `question` is 1 to {MAX_QUESTION_CHARS} characters"
            ));
        }
        let options = asked["options"].as_array().map_or(&[][..], Vec::as_slice);
        if !OPTIONS.contains(&options.len()) {
            return Some("`options` is a list of 2 to 6 options".to_owned());
        }
        for (at, option) in options.iter().enumerate() {
            let (label, detail) = (&option["label"], &option["detail"]);
            if !within(label, MAX_LABEL_CHARS)
                || !(detail.is_null() || *detail == "" || within(detail, MAX_DETAIL_CHARS))
            {
                return Some(format!(
                    "a `label` is 1 to {MAX_LABEL_CHARS} characters, and a `detail` at most \
                     {MAX_DETAIL_CHARS}"
                ));
            }
            if options[..at].iter().any(|other| other["label"] == *label) {
                return Some(format!("two options are called {label}"));
            }
        }
    }
    None
}

struct Ask;

impl Tool for Ask {
    fn name(&self) -> &'static str {
        ASK
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: ASK.to_owned(),
            description: "Asks the person to choose, when only they can decide. They pick or \
                          write something else. It ends your turn: their answer is the next \
                          message."
                .to_owned(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "questions": { "type": "array", "minItems": 1, "maxItems": MAX_QUESTIONS, "items": {
                        "type": "object",
                        "properties": {
                            "question": { "type": "string" },
                            "multiple": { "type": "boolean", "description": "They may pick several." },
                            "options": { "type": "array", "minItems": 2, "maxItems": 6, "items": {
                                "type": "object",
                                "properties": {
                                    "label": { "type": "string" },
                                    "detail": { "type": "string" }
                                },
                                "required": ["label"]
                            }}
                        },
                        "required": ["question", "options"]
                    }}
                },
                "required": ["questions"]
            }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    /// A run that may only suggest may ask.
    fn read_only(&self) -> bool {
        true
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        _env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            match refused(input) {
                Some(why) => Err(why),
                None => Ok("Asked. The answer is the person's next message.".to_owned()),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(question: &str, labels: &[&str]) -> Value {
        let options: Vec<Value> = labels.iter().map(|l| json!({ "label": l })).collect();
        json!({ "question": question, "options": options })
    }

    #[test]
    fn what_cannot_be_shown_to_a_person_is_refused_with_why() {
        let asks = |questions: Vec<Value>| refused(&json!({ "questions": questions }));
        let good = || one("Which one?", &["A", "B"]);
        assert_eq!(asks(vec![good()]), None);
        assert_eq!(asks(vec![good(), good(), good(), good()]), None);
        for bad in [
            vec![],
            vec![good(), good(), good(), good(), good()],
            vec![one(" ", &["A", "B"])],
            vec![one("Which?", &["A"])],
            vec![one("Which?", &["A", "A"])],
            vec![one("Which?", &["A", ""])],
            vec![one("Which?", &["1", "2", "3", "4", "5", "6", "7"])],
            vec![one(&"w".repeat(301), &["A", "B"])],
            vec![json!({ "question": "Which?", "options": ["A", "B"] })],
        ] {
            assert!(asks(bad.clone()).is_some(), "{bad:?}");
        }
        assert!(refused(&json!({})).is_some());
    }
}
