//! `remember`, `recall` and `forget`: the agent's own memories, as far as the conversation the run
//! is in may have them (`jian_store`'s rule for recall). One it may not have does not exist to the
//! run: it is not read, not changed and not forgotten.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_llm::ToolSpec;
use jian_store::{Memory, MemoryWrite, OriginKind, StoreError};
use serde_json::{Value, json};

use crate::recall::{told, words};
use crate::tool::{Tool, ToolEnv};

pub(crate) fn memory_tools() -> Vec<Arc<dyn Tool>> {
    vec![Arc::new(Remember), Arc::new(Recall), Arc::new(Forget)]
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

async fn here(env: &ToolEnv<'_>, key: &str) -> Result<Option<Memory>, String> {
    env.db
        .recallable_memory(env.ctx, env.agent, env.thread, key, env.now_ms)
        .await
        .map_err(|e| e.to_string())
}

/// The same one, to change it. What a person wrote for the agent is told in every conversation, so
/// no conversation changes it: written over in one, it would be lost to all the others, and anyone
/// who writes to the agent could ask for that.
async fn to_change(env: &ToolEnv<'_>, key: &str) -> Result<Option<Memory>, String> {
    match here(env, key).await? {
        Some(memory) if memory.origin.kind == OriginKind::Manual => Err(format!(
            "`{key}` was written by a person, and only people change it, in your memories in Jian"
        )),
        found => Ok(found),
    }
}

fn none_here(key: &str) -> String {
    format!("there is no memory `{key}` here")
}

struct Remember;

impl Tool for Remember {
    fn name(&self) -> &'static str {
        "remember"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "remember",
            "Keeps a fact in the agent's memory under a key (lowercase letters, digits, `_`, `-`). \
             A key you can recall is written over.",
            json!({
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "content": { "type": "string" }
                },
                "required": ["key", "content"]
            }),
        )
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
            let key = text(input, "key")?;
            // Written only over what was just found to be this conversation's to change, or over
            // nothing: what was learned in private elsewhere is neither lost nor moved here.
            let version = to_change(env, key)
                .await?
                .map_or(0, |memory| memory.version);
            let write = MemoryWrite {
                content: text(input, "content")?.to_owned(),
                origin: Some(env.thread.clone()),
                expected_version: Some(version),
                ..MemoryWrite::default()
            };
            match env
                .db
                .write_memory(env.ctx, env.agent, key, &write, env.now_ms)
                .await
            {
                Ok(_) => Ok(format!("remembered `{key}`")),
                Err(StoreError::VersionConflict { .. }) if version == 0 => Err(format!(
                    "the key `{key}` is taken by something that is not for this conversation: \
                     use another key"
                )),
                Err(StoreError::VersionConflict { .. }) => Err(format!(
                    "`{key}` was changed just now: recall it and try again"
                )),
                Err(error) => Err(error.to_string()),
            }
        })
    }
}

struct Recall;

impl Tool for Recall {
    fn name(&self) -> &'static str {
        "recall"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "recall",
            "Reads the agent's memory: one by its `key`, or those that share words with `query`.",
            json!({
                "type": "object",
                "properties": {
                    "key": { "type": "string" },
                    "query": { "type": "string" }
                }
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
            if let Some(key) = input["key"].as_str().filter(|key| !key.is_empty()) {
                let memory = here(env, key).await?.ok_or_else(|| none_here(key))?;
                return Ok(memory.content);
            }
            let query = input["query"]
                .as_str()
                .ok_or("give the `key` of a memory, or a `query` to look for")?;
            let found = env
                .db
                .recall_memories(env.ctx, env.agent, env.thread, &words(&[query]), env.now_ms)
                .await
                .map_err(|e| e.to_string())?;
            Ok(told(&found, env.room).unwrap_or_else(|| {
                "no memory is found by that; try a word that few of them would have".to_owned()
            }))
        })
    }
}

struct Forget;

impl Tool for Forget {
    fn name(&self) -> &'static str {
        "forget"
    }

    fn spec(&self) -> ToolSpec {
        spec(
            "forget",
            "Deletes a memory that is wrong or no longer needed. It cannot be undone.",
            json!({
                "type": "object",
                "properties": { "key": { "type": "string" } },
                "required": ["key"]
            }),
        )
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
            let key = text(input, "key")?;
            let memory = to_change(env, key).await?.ok_or_else(|| none_here(key))?;
            let gone = env
                .db
                .delete_memory(env.ctx, env.agent, key, Some(memory.version), env.now_ms)
                .await;
            match gone {
                Ok(true) => Ok(format!("forgot `{key}`")),
                Ok(false) => Err(none_here(key)),
                Err(StoreError::VersionConflict { .. }) => Err(format!(
                    "`{key}` was changed just now: recall it before you forget it"
                )),
                Err(error) => Err(error.to_string()),
            }
        })
    }
}
