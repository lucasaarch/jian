//! `use_machine`: where the conversation's commands and files are, when it may be more than one
//! place. The same agent works on the gateway or on somebody's computer, and moves between them.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use serde_json::{Value, json};

use crate::tool::{Tool, ToolEnv};

/// The name of the tool.
pub const USE_MACHINE: &str = "use_machine";

/// The tool, for a run in a conversation where the person can (`asks`) be shown the choice.
#[must_use]
pub fn machine_tool(asks: bool) -> Arc<dyn Tool> {
    Arc::new(UseMachine { asks })
}

/// Whether a call of it puts the choice to the person, and does not make it.
pub(crate) fn asks(input: &Value) -> bool {
    input["machine"].as_str().is_none_or(str::is_empty)
}

struct UseMachine {
    asks: bool,
}

impl Tool for UseMachine {
    fn name(&self) -> &'static str {
        USE_MACHINE
    }

    fn spec(&self) -> ToolSpec {
        let ask = if self.asks {
            " Without `machine` the person is asked, which ends your turn: do it when where \
             matters and neither they nor the work says."
        } else {
            ""
        };
        ToolSpec {
            name: USE_MACHINE.to_owned(),
            description: format!(
                "Moves this conversation's commands and files to another machine, by its id. Files \
                 and background jobs stay where they are.{ask}"
            ),
            input_schema: json!({
                "type": "object",
                "properties": { "machine": { "type": "string" } }
            }),
            cache: false,
        }
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let places = env.machine.places().await;
            if !asks(input) {
                let id = input["machine"].as_str().unwrap_or_default();
                let place = places
                    .iter()
                    .find(|place| place.id == id)
                    .ok_or_else(|| format!("there is no machine `{id}` to work on now"))?;
                env.machine.use_place(id).await.map_err(|e| e.to_string())?;
                return Ok(format!("You work on {} from here on.", place.name));
            }
            if !self.asks {
                return Err("say which machine: nobody can be shown a choice here".to_owned());
            }
            if places.len() < 2 {
                return Err("there is only one machine to work on".to_owned());
            }
            let machines: Vec<Value> = places
                .iter()
                .map(|place| {
                    json!({
                        "id": place.id, "name": place.name, "kind": place.kind.as_str(),
                        "os": place.os, "current": place.current,
                    })
                })
                .collect();
            // The panel shows these: what there was to choose from when it was asked.
            Ok(json!({ "asked": "The answer is the person's next message.", "machines": machines })
                .to_string())
        })
    }
}
