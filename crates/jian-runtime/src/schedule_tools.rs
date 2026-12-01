//! `save_schedule`, `list_schedules` and `delete_schedule`: the agent keeps the schedules of the person
//! it is talking to, as they ask.
//!
//! A schedule is carried out later with every tool, as work that person authorised. So it is theirs
//! alone: the tools see and change only what that person made, in a conversation with them and nobody
//! else, and it answers there. A run nobody asked for has none of them (the gateway leaves them out):
//! a schedule would make others.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_core::parse_instant_ms;
use jian_llm::ToolSpec;
use jian_store::{
    AccountId, MAX_SCHEDULES_PER_AGENT, NewSchedule, Schedule, ScheduleId, SchedulePatch, When,
};
use serde_json::{Value, json};

use crate::families::LATER;
use crate::tool::{Family, Tool, ToolEnv};

/// The names of the three.
pub const SCHEDULE_TOOLS: [&str; 3] = ["save_schedule", "list_schedules", "delete_schedule"];

pub(crate) fn schedule_tools() -> Vec<Arc<dyn Tool>> {
    vec![Arc::new(Save), Arc::new(List), Arc::new(Delete)]
}

fn spec(name: &str, description: &str, schema: Value) -> ToolSpec {
    ToolSpec {
        name: name.to_owned(),
        description: description.to_owned(),
        input_schema: schema,
        cache: false,
    }
}

fn text<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input[key].as_str().map(str::trim)
}

/// Whose schedules they are here.
async fn person(env: &ToolEnv<'_>) -> Result<AccountId, String> {
    env.db
        .only_person_in(env.ctx, env.thread)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "only in a conversation with one person are there schedules".to_owned())
}

async fn theirs(env: &ToolEnv<'_>, person: &AccountId) -> Result<Vec<Schedule>, String> {
    let limit = u32::try_from(MAX_SCHEDULES_PER_AGENT).unwrap_or(u32::MAX);
    let page = env.db.list_schedules(env.ctx, env.agent, None, limit).await;
    let all = page.map_err(|e| e.to_string())?.items;
    Ok(all
        .into_iter()
        .filter(|schedule| schedule.created_by == *person)
        .collect())
}

/// One of theirs. One of somebody else is as one that never was.
async fn one(env: &ToolEnv<'_>, id: &str) -> Result<ScheduleId, String> {
    let person = person(env).await?;
    let found = theirs(env, &person).await?;
    found
        .into_iter()
        .find(|schedule| schedule.id.as_str() == id)
        .map(|schedule| schedule.id)
        .ok_or_else(|| format!("there is no schedule `{id}` of theirs"))
}

/// The time that was given, if one was.
fn when(input: &Value) -> Result<Option<When>, String> {
    match (text(input, "at"), text(input, "cron")) {
        (Some(_), Some(_)) => Err("give `at` or `cron`, not both".to_owned()),
        (Some(at), None) => parse_instant_ms(at)
            .map(|at| Some(When::Once(at)))
            .ok_or_else(|| {
                "`at` is not an ISO 8601 time with an offset, like 2027-01-05T09:00:00-03:00"
                    .to_owned()
            }),
        (None, Some(cron)) => Ok(Some(When::Cron(cron.to_owned()))),
        (None, None) => Ok(None),
    }
}

fn told(schedule: &Schedule) -> Value {
    let mut line = json!({
        "id": schedule.id.as_str(),
        "name": schedule.name,
        "instruction": schedule.instruction,
        "on": schedule.enabled,
        "next": schedule.next_run_at,
        "lastRun": schedule.last_run_at,
    });
    if let Some(cron) = &schedule.cron {
        line["cron"] = json!(cron);
        line["timeZone"] = json!(schedule.time_zone);
    } else {
        line["at"] = json!(schedule.run_at);
    }
    if let Some(error) = &schedule.last_error {
        line["lastError"] = json!(error);
    }
    line
}

struct Save;

impl Tool for Save {
    fn name(&self) -> &'static str {
        SCHEDULE_TOOLS[0]
    }

    fn spec(&self) -> ToolSpec {
        spec(
            self.name(),
            "Keeps something to be done later or again and again, as the person asked: at its time \
             you are called in this conversation with the instruction, and every tool. Give `cron` \
             (minute hour day month weekday, in the zone you are told the time in, every 5 minutes \
             at most) or `at` (once, ISO 8601 with its offset). With `id` it changes that one, and \
             only what you give.",
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "name": { "type": "string" },
                    "instruction": {
                        "type": "string",
                        "description": "All you need to know then: what is said now may be gone."
                    },
                    "cron": { "type": "string" },
                    "at": { "type": "string" },
                    "enabled": { "type": "boolean" }
                }
            }),
        )
    }

    fn family(&self) -> Family {
        LATER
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
            let when = when(input)?;
            let said = if let Some(id) = text(input, "id").filter(|id| !id.is_empty()) {
                change(env, id, input, when).await?
            } else {
                make(env, input, when).await?
            };
            Ok(told(&said).to_string())
        })
    }
}

async fn change(
    env: &ToolEnv<'_>,
    id: &str,
    input: &Value,
    when: Option<When>,
) -> Result<Schedule, String> {
    let found = one(env, id).await?;
    // The cron is read where the agent is told the time, whatever zone the old one was in.
    let cron = matches!(when, Some(When::Cron(_)));
    let patch = SchedulePatch {
        name: text(input, "name").map(str::to_owned),
        instruction: text(input, "instruction").map(str::to_owned),
        when,
        time_zone: cron.then(|| env.zone.to_owned()),
        enabled: input["enabled"].as_bool(),
    };
    env.db
        .update_schedule(env.ctx, env.agent, &found, &patch, env.now_ms)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("there is no schedule `{id}` of theirs"))
}

async fn make(env: &ToolEnv<'_>, input: &Value, when: Option<When>) -> Result<Schedule, String> {
    let missing = || "a new schedule needs `name`, `instruction` and one of `cron` and `at`";
    let new = NewSchedule {
        name: text(input, "name").ok_or_else(missing)?.to_owned(),
        instruction: text(input, "instruction").ok_or_else(missing)?.to_owned(),
        when: when.ok_or_else(missing)?,
        time_zone: Some(env.zone.to_owned()),
        thread: Some(env.thread.clone()),
    };
    let person = person(env).await?;
    // Made again, as after a crash, it is the one that was made.
    let same = theirs(env, &person).await?.into_iter().find(|old| {
        let at = old.run_at.as_deref().and_then(parse_instant_ms);
        let time = match &new.when {
            When::Once(ms) => at == Some(*ms),
            When::Cron(cron) => old.cron.as_deref() == Some(cron),
        };
        time && old.enabled && old.name == new.name && old.instruction == new.instruction
    });
    if let Some(same) = same {
        return Ok(same);
    }
    env.db
        .create_schedule(env.ctx, &person, env.agent, &new, env.now_ms)
        .await
        .map_err(|e| e.to_string())
}

struct List;

impl Tool for List {
    fn name(&self) -> &'static str {
        SCHEDULE_TOOLS[1]
    }

    fn spec(&self) -> ToolSpec {
        spec(
            self.name(),
            "The schedules of the person you are talking to, one a line.",
            json!({ "type": "object", "properties": {} }),
        )
    }

    fn family(&self) -> Family {
        LATER
    }

    fn needs_machine(&self) -> bool {
        false
    }

    fn read_only(&self) -> bool {
        true
    }

    fn call<'a>(
        &'a self,
        _input: &'a Value,
        env: &'a ToolEnv<'a>,
    ) -> BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let person = person(env).await?;
            let all = theirs(env, &person).await?;
            if all.is_empty() {
                return Ok("They have none.".to_owned());
            }
            let lines: Vec<String> = all.iter().map(|one| told(one).to_string()).collect();
            Ok(lines.join("\n"))
        })
    }
}

struct Delete;

impl Tool for Delete {
    fn name(&self) -> &'static str {
        SCHEDULE_TOOLS[2]
    }

    fn spec(&self) -> ToolSpec {
        spec(
            self.name(),
            "Deletes a schedule, as the person asked. To stop it for a while, save it with \
             `enabled` false.",
            json!({
                "type": "object",
                "properties": { "id": { "type": "string" } },
                "required": ["id"]
            }),
        )
    }

    fn family(&self) -> Family {
        LATER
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
            let id = text(input, "id").unwrap_or_default();
            let found = one(env, id).await?;
            env.db
                .delete_schedule(env.ctx, env.agent, &found)
                .await
                .map_err(|e| e.to_string())?;
            Ok(format!("deleted `{id}`"))
        })
    }
}
