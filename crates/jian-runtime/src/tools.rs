//! The tools every run has: `shell` and the programming tools (`code_tools`) on the run's
//! machine, and those that need none: the agent's memory (`memory_tools`), `skill` and the rest.

pub(crate) mod artifact_tools;
pub(crate) mod ask_tools;
#[cfg(test)]
mod code_tests;
pub(crate) mod code_tools;
pub(crate) mod machine_tools;
pub(crate) mod memory_tools;
pub(crate) mod objective_tools;
pub(crate) mod plan_tools;
pub(crate) mod result_tools;
pub(crate) mod schedule_tools;
pub(crate) mod subagent_tools;
pub(crate) mod summary_tools;
pub(crate) mod wake_tools;

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use serde_json::{Value, json};

use self::artifact_tools::artifact_tools;
use self::ask_tools::ask_tool;
use self::code_tools::code_tools;
use self::memory_tools::memory_tools;
use self::objective_tools::objective_tools;
use self::result_tools::result_tools;
use self::schedule_tools::schedule_tools;
use self::subagent_tools::subagent_tools;
use self::summary_tools::summary_tool;
use self::wake_tools::wake_tools;
use crate::guard::Guarded;
use crate::results::floor;
use crate::script_ops;
use crate::tool::{Tool, ToolEnv, Tools};

/// The standard set. The tools that change something on the machine wait for a person; the
/// rest run at once. The objective and subagent tools are in it; a run that must not have them
/// drops them with `Tools::without`.
#[must_use]
pub fn standard_tools() -> Tools {
    Tools::new()
        .with(Arc::new(Shell))
        .with_all(code_tools())
        .with_all(memory_tools())
        .with(Arc::new(OpenSkill))
        .with_all(result_tools())
        .with_all(objective_tools())
        .with_all(subagent_tools())
        .with_all(wake_tools())
        .with_all(schedule_tools())
        .with_all(artifact_tools())
        .with(ask_tool())
        .with(summary_tool())
}

fn spec(name: &str, description: &str, schema: Value) -> ToolSpec {
    ToolSpec {
        name: name.to_owned(),
        description: description.to_owned(),
        input_schema: schema,
        cache: false,
    }
}

fn text<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> {
    input
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("`{key}` is required and must be a string"))
}

/// Room for the line that says there is more.
const MORE: usize = 160;

/// The part of a skill from `offset` that fits in `room` bytes. Cut as any result is, from the middle,
/// it would be followed with a hole in it: it is given from its start, and says where it goes on.
fn part(text: &str, offset: usize, room: usize) -> String {
    let rest = &text[floor(text, offset)..];
    if rest.len() <= room {
        return rest.to_owned();
    }
    let mut end = floor(rest, room.saturating_sub(MORE).max(1));
    // On a line's end when one is near, so no step of it is broken in two.
    if let Some(line) = rest[..end]
        .rfind('\n')
        .filter(|at| end - at < 400 && *at > 0)
    {
        end = line + 1;
    }
    if end == 0 {
        end = rest.chars().next().map_or(0, char::len_utf8);
    }
    let next = text.len() - rest.len() + end;
    format!(
        "{}\n[This skill goes on: read it from offset {next} of {} before you follow it.]",
        &rest[..end],
        text.len()
    )
}

struct Shell;

impl Tool for Shell {
    fn name(&self) -> &'static str {
        "shell"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "shell",
            "Runs a command on the run's machine and returns its output. `background: true` returns a job id, for process_output. Change files with edit_file or apply_patch.",
            json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string" },
                    "timeout_ms": { "type": "integer", "description": "At most 120000; ignored in the background." },
                    "background": { "type": "boolean" }
                },
                "required": ["command"]
            }),
        )
    }

    fn needs_machine(&self) -> bool {
        true
    }

    fn guarded(&self) -> Guarded {
        Guarded::Command
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let machine = env.machine.get().await.map_err(|e| e.to_string())?;
            let machine = machine.as_ref();
            if input.get("background").and_then(Value::as_bool) == Some(true) {
                script_ops::start(machine, env.machine, env.run, input).await
            } else {
                script_ops::run_command(machine, input).await
            }
        })
    }
}

/// The name of the tool that reads a skill.
pub(crate) const SKILL: &str = "skill";

struct OpenSkill;

impl Tool for OpenSkill {
    fn name(&self) -> &'static str {
        SKILL
    }

    fn spec(&self) -> ToolSpec {
        spec(
            SKILL,
            "Reads the full instructions of one skill from the index in the system prompt, or with \
             `file` one of the files its instructions name. A long one is given in parts: read on \
             from the `offset` it names.",
            json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "file": { "type": "string" },
                    "offset": { "type": "integer" }
                },
                "required": ["name"]
            }),
        )
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn read_only(&self) -> bool {
        true
    }

    fn call<'a>(
        &'a self,
        input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let name = text(input, "name")?;
            let skill = env
                .skills
                .get(name)
                .ok_or_else(|| format!("no skill is offered under the name `{name}`"))?;
            let offset = input["offset"].as_u64().unwrap_or(0);
            let offset = usize::try_from(offset).unwrap_or(usize::MAX);
            let text = match input.get("file").and_then(Value::as_str) {
                Some(file) => skill
                    .files
                    .get(file)
                    .ok_or_else(|| format!("the skill `{name}` has no file `{file}`"))?,
                None => &skill.instructions,
            };
            Ok(part(text, offset, env.room))
        })
    }
}
