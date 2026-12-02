//! A plan's way to the run's tools. Each call a plan makes is one of the run's own: it is looked up
//! among the same tools, after every cut that was made to them, and goes through the same checks.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, PoisonError};

use futures_util::future::BoxFuture;
use jian_llm::{ToolCall, ToolSpec};
use jian_skills::RunSkills;
use jian_store::{Run, StoreError};
use serde_json::Value;

use super::Runner;
use super::calls::{Checked, Exec};
use super::step::Step;
use crate::in_run::Session;
use crate::plan::run::{CallError, Calls, Found, Limits, run_plan};
use crate::results::result_room;
use crate::signature::signature;
use crate::tools::result_tools::whole;

/// How many tools are named beside one there is not.
const NEAR: usize = 3;

struct Nested<'a> {
    runner: &'a Runner<'a>,
    run: &'a Run,
    skills: &'a RunSkills,
    session: &'a Session,
    /// The id of the call that brought the plan. A tool that keys what it makes by its call must
    /// find another one for each.
    call: &'a str,
    made: AtomicU32,
    used: Mutex<BTreeSet<&'static str>>,
    /// What ends the run, not only the plan.
    broke: Mutex<Option<StoreError>>,
}

impl Nested<'_> {
    fn ended(&self, error: StoreError) -> CallError {
        let why = error.to_string();
        *self.broke.lock().unwrap_or_else(PoisonError::into_inner) = Some(error);
        CallError::Refused(why)
    }

    fn composable(&self, spec: &ToolSpec) -> bool {
        let tool = self.runner.tools.get(&spec.name);
        tool.is_some_and(|tool| tool.composable())
    }

    fn near(&self, tool: &str) -> String {
        let found = self
            .session
            .catalog()
            .search(&tool.replace('_', " "), usize::MAX);
        let lines: Vec<String> = found
            .into_iter()
            .filter(|spec| self.composable(spec))
            .take(NEAR)
            .map(signature)
            .collect();
        if lines.is_empty() {
            String::new()
        } else {
            format!(". Near it:\n{}", lines.join("\n"))
        }
    }
}

impl Calls for Nested<'_> {
    fn find(&self, name: &str) -> Found {
        match self.runner.tools.get(name) {
            Some(tool) if tool.composable() => {
                let schema = tool.spec().input_schema;
                let required = schema["required"].as_array().into_iter().flatten();
                Found::Ready {
                    read_only: tool.read_only(),
                    required: required
                        .filter_map(|key| Some(key.as_str()?.to_owned()))
                        .collect(),
                }
            }
            Some(_) => Found::Not(format!(
                "`{name}` is called directly: a plan calls the tools of connected accounts"
            )),
            None => Found::Not(format!("there is no tool `{name}`{}", self.near(name))),
        }
    }

    fn signature(&self, name: &str) -> String {
        let spec = self.session.catalog().spec(name);
        spec.map(|spec| format!("It is called as {}", signature(spec)))
            .unwrap_or_default()
    }

    fn call<'a>(&'a self, name: &'a str, input: Value) -> BoxFuture<'a, Result<String, CallError>> {
        Box::pin(async move {
            let Some(tool) = self.runner.tools.get(name).filter(|t| t.composable()) else {
                return Err(CallError::Refused(format!("there is no tool `{name}`")));
            };
            let number = self.made.fetch_add(1, Ordering::Relaxed);
            let call = ToolCall {
                id: format!("{}.{number}", self.call),
                name: name.to_owned(),
                input,
            };
            self.used
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .insert(tool.name());
            let guard = &self.session.guard;
            let checked = self
                .runner
                .checked(self.run, tool.as_ref(), &call, self.skills, guard)
                .await;
            match checked {
                Ok(Checked::Ran(Ok(Some(text)))) => Ok(text),
                Ok(Checked::Ran(Ok(None))) => Err(CallError::Refused(format!(
                    "`{name}` has to wait, which a plan cannot"
                ))),
                Ok(Checked::Ran(Err(why))) => Err(CallError::Failed(why)),
                Ok(Checked::Refused(why)) => Err(CallError::Refused(why)),
                Err(error) => Err(self.ended(error)),
            }
        })
    }

    fn result<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Option<String>, CallError>> {
        Box::pin(async move {
            whole(id, self.runner.db, self.runner.ctx, &self.run.thread)
                .await
                .map_err(CallError::Failed)
        })
    }
}

impl Runner<'_> {
    /// Runs the plan of a `use_tools` call.
    pub(super) async fn plan(
        &self,
        run: &Run,
        call: &ToolCall,
        step: &Step,
        skills: &RunSkills,
        session: &Session,
    ) -> Result<Exec, StoreError> {
        self.db.record_run_call(self.ctx, &run.id).await?;
        let nested = Nested {
            runner: self,
            run,
            skills,
            session,
            call: &call.id,
            made: AtomicU32::new(0),
            used: Mutex::default(),
            broke: Mutex::default(),
        };
        let room = result_room(self.model.context_window);
        let limits = Limits::default();
        let result = run_plan(&call.input, &nested, &session.plans, room, &limits).await;
        let (used, broke) = (nested.used.into_inner(), nested.broke.into_inner());
        if let Some(error) = broke.unwrap_or_else(PoisonError::into_inner) {
            return Err(error);
        }
        for name in used.unwrap_or_else(PoisonError::into_inner) {
            self.used(run, name, step, session).await?;
        }
        Ok(match result {
            Ok(text) => Exec::Result(text, false),
            Err(why) => Exec::Result(why, true),
        })
    }
}
