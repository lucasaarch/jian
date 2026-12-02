//! One step of a run: what the model wrote and what its calls came to, and how a step that waits
//! is written down and read back.

use jian_llm::{Part, TextBlock, ToolCall};

use crate::tools::ask_tools::ASK;
#[cfg(feature = "machines")]
use crate::tools::machine_tools::{USE_MACHINE, asks};

/// One tool result of a step, as the model and the thread read it.
pub(super) struct Answered {
    pub(super) id: String,
    pub(super) text: String,
    pub(super) is_error: bool,
    /// What the tool returned before it was cut. Of a step read back after a pause, as it was cut.
    pub(super) full: String,
    /// What the whole of it is kept under, if it was cut and kept.
    pub(super) kept: Option<i64>,
    /// The tools it loaded.
    pub(super) loads: Vec<String>,
    /// How long it took, in milliseconds. A call that waited on a subagent has none.
    pub(super) ms: Option<u64>,
}

/// A model step whose calls are not all answered yet. It is all a run needs to go on after a
/// call that waits on a person: the rest of the run is read again from the thread.
pub(super) struct Step {
    /// The step's number, which keys the messages it writes.
    pub(super) index: u32,
    /// What the model said before its calls.
    pub(super) text: String,
    /// The whole of what it wrote, in order. Empty for a step read back after a pause: what it
    /// thought is not kept, and all of it is then left out.
    pub(super) parts: Vec<Part>,
    /// The answer was cut at the most the model may write.
    pub(super) cut: bool,
    /// The calls it made, over-long ones already cut (see `too_big`).
    pub(super) calls: Vec<ToolCall>,
    /// Whether each call's input was over the limit and is not run.
    pub(super) too_big: Vec<bool>,
    /// The results so far, one per call in order.
    pub(super) results: Vec<Answered>,
    /// The seq of the message that holds the calls in the thread: history before it is read as
    /// the thread says, the step itself is kept structured.
    pub(super) first_seq: i64,
}

impl Step {
    /// Whether it put a question to the person.
    pub(super) fn asked(&self) -> bool {
        let mut answered = self.calls.iter().zip(&self.results);
        answered.any(|(call, result)| {
            #[cfg(feature = "machines")]
            let where_to_work = call.name == USE_MACHINE && asks(&call.input);
            #[cfg(not(feature = "machines"))]
            let where_to_work = false;
            (call.name == ASK || where_to_work) && !result.is_error
        })
    }

    /// What the model wrote, as the conversation holds it.
    pub(super) fn assistant_parts(&self) -> Vec<Part> {
        if !self.parts.is_empty() {
            let mut changed = false;
            let mut kept = Vec::new();
            for part in &self.parts {
                match part {
                    Part::ToolUse { id, name, .. } => {
                        let Some(at) = self.calls.iter().position(|call| call.id == *id) else {
                            changed = true;
                            continue;
                        };
                        changed |= self.too_big[at];
                        let input = if self.too_big[at] {
                            serde_json::json!({})
                        } else {
                            self.calls[at].input.clone()
                        };
                        kept.push(Part::ToolUse {
                            id: id.clone(),
                            name: name.clone(),
                            input,
                        });
                    }
                    // Thought after a call that goes back changed, or not at all: a provider
                    // refuses thinking whose past is not what it was.
                    Part::Thinking { .. } | Part::RedactedThinking(_) if changed => {}
                    other => kept.push(other.clone()),
                }
            }
            return kept;
        }
        let mut parts = Vec::new();
        if !self.text.trim().is_empty() {
            parts.push(Part::Text(TextBlock::new(self.text.clone())));
        }
        for (call, big) in self.calls.iter().zip(&self.too_big) {
            parts.push(Part::ToolUse {
                id: call.id.clone(),
                name: call.name.clone(),
                input: if *big {
                    serde_json::json!({})
                } else {
                    call.input.clone()
                },
            });
        }
        parts
    }

    /// What the run writes into `runs.resume` while `call_id` waits.
    pub(super) fn to_resume(&self, call_id: &str) -> String {
        serde_json::json!({
            "callId": call_id,
            "step": self.index,
            "text": self.text,
            "firstSeq": self.first_seq,
            "calls": self.calls.iter().zip(&self.too_big).map(|(call, big)| {
                serde_json::json!({
                    "id": call.id, "name": call.name, "input": call.input, "tooBig": big,
                })
            }).collect::<Vec<_>>(),
            "results": self.results.iter().map(|r| {
                serde_json::json!({ "id": r.id, "text": r.text, "isError": r.is_error, "kept": r.kept,
                    "loads": r.loads, "ms": r.ms })
            }).collect::<Vec<_>>(),
        })
        .to_string()
    }

    /// The step a paused run wrote down; `None` when it is not what [`to_resume`] writes.
    pub(super) fn from_resume(text: &str) -> Option<Self> {
        let v: serde_json::Value = serde_json::from_str(text).ok()?;
        let mut calls = Vec::new();
        let mut too_big = Vec::new();
        for call in v["calls"].as_array()? {
            calls.push(ToolCall {
                id: call["id"].as_str()?.to_owned(),
                name: call["name"].as_str()?.to_owned(),
                input: call["input"].clone(),
            });
            too_big.push(call["tooBig"].as_bool()?);
        }
        let mut results = Vec::new();
        for r in v["results"].as_array()? {
            results.push(Answered {
                id: r["id"].as_str()?.to_owned(),
                text: r["text"].as_str()?.to_owned(),
                is_error: r["isError"].as_bool()?,
                full: r["text"].as_str()?.to_owned(),
                // A run paused before results were kept has none.
                kept: r["kept"].as_i64(),
                // And one paused before tools were loaded loaded none.
                loads: r["loads"].as_array().map_or_else(Vec::new, |names| {
                    let names = names.iter().filter_map(|name| name.as_str());
                    names.map(str::to_owned).collect()
                }),
                ms: r["ms"].as_u64(),
            });
        }
        Some(Self {
            index: u32::try_from(v["step"].as_u64()?).ok()?,
            text: v["text"].as_str()?.to_owned(),
            parts: Vec::new(),
            cut: false,
            calls,
            too_big,
            results,
            first_seq: v["firstSeq"].as_i64()?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_step_that_waits_comes_back_with_what_it_loaded() {
        let answered = |id: &str, loads: &[&str]| Answered {
            id: id.to_owned(),
            text: "ok".to_owned(),
            is_error: false,
            full: "ok".to_owned(),
            kept: None,
            loads: loads.iter().map(|name| (*name).to_owned()).collect(),
            ms: Some(40),
        };
        let call = |id: &str| ToolCall {
            id: id.to_owned(),
            name: "find_tools".to_owned(),
            input: serde_json::json!({}),
        };
        let step = Step {
            index: 2,
            text: String::new(),
            parts: Vec::new(),
            cut: false,
            calls: vec![call("a"), call("b")],
            too_big: vec![false, false],
            results: vec![answered("a", &["z", "y"]), answered("b", &[])],
            first_seq: 7,
        };
        let written = step.to_resume("b");
        let back = Step::from_resume(&written).unwrap();
        let loads: Vec<_> = back.results.iter().map(|r| r.loads.clone()).collect();
        assert_eq!(loads, [vec!["z".to_owned(), "y".to_owned()], Vec::new()]);
        // A run that was parked by an older Jian says nothing of it.
        let mut old: serde_json::Value = serde_json::from_str(&written).unwrap();
        for result in old["results"].as_array_mut().unwrap() {
            result.as_object_mut().unwrap().remove("loads");
        }
        let back = Step::from_resume(&old.to_string()).unwrap();
        assert!(back.results.iter().all(|r| r.loads.is_empty()));
        assert!(back.results.iter().all(|r| r.ms == Some(40)));
    }
}
