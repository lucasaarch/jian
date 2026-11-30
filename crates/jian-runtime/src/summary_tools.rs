//! `summarize`: the agent says when a conversation that is nearly full is turned into a summary. It
//! is told that it may, and the loop does it.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use serde_json::{Value, json};

use crate::tool::{Tool, ToolEnv};

/// The name of the tool.
pub const SUMMARIZE: &str = "summarize";

pub(crate) fn summary_tool() -> Arc<dyn Tool> {
    Arc::new(Summarize)
}

struct Summarize;

impl Tool for Summarize {
    fn name(&self) -> &'static str {
        SUMMARIZE
    }

    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: SUMMARIZE.to_owned(),
            description: "Turns this conversation into a summary before your next step. Only once \
                          told it is nearly full, where nothing is half done."
                .to_owned(),
            input_schema: json!({ "type": "object", "properties": {} }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    /// It changes nothing but what the agent itself has in front of it.
    fn read_only(&self) -> bool {
        true
    }

    /// Answered by the loop, which is what holds the conversation.
    fn call<'a>(
        &'a self,
        _input: &'a Value,
        _env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(std::future::ready(Err(
            "it cannot be summarized from here".to_owned()
        )))
    }
}
