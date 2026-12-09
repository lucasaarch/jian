//! The tools a run is given.

//!
//! A run that ends `done` in the thread of a chat channel sends what it said to that chat
//! ([`crate::ChannelHub::deliver_answer`]), once: the run is terminal after it.

use jian_core::ThreadKind;
use jian_runtime::machine_tool;
use jian_runtime::{
    ASK, MAX_SUBAGENT_DEPTH, MachineSlot, OBJECTIVE_TOOLS, SCHEDULE_TOOLS, SUBAGENT_TOOLS,
    WAKE_TOOLS, standard_tools,
};
use jian_store::{Database, Proactivity, Run, RunOrigin, TenantCtx};

use crate::channels::hub::ChannelHub;
use crate::machines::browser_tools::{RunPages, browser_tools};
use crate::people::tools::{people_tools, stranger_tools};
use crate::skills::workspace_skills;

use super::AgentRunner;

/// The agent's own memory, which is told and kept in its conversations.
pub(super) const MEMORY_TOOLS: [&str; 3] = ["remember", "recall", "forget"];

/// The same set with what a subagent's work needs: it answers the run that asked, so it keeps
/// nothing of its own for later and meets no people. Artifacts stay scoped to the subagent's
/// thread and project, just like every other run.
pub(super) fn for_a_subagent(tools: jian_runtime::Tools) -> jian_runtime::Tools {
    let people = people_tools(None);
    let people: Vec<&str> = people.iter().map(|tool| tool.name()).collect();
    tools
        .without(&OBJECTIVE_TOOLS)
        .without(&MEMORY_TOOLS)
        .without(&WAKE_TOOLS)
        .without(&[ASK])
        .without(&people)
}

/// The tools a run has. A subagent has those its work may need (`for_a_subagent`), and one
/// at the deepest level hands nothing on. A run a wake started (`origin = wake`)
/// has every tool only when its agent is in `act` mode; otherwise it has the read-only ones, so
/// what it says is a suggestion. This is a filter on the tool list, not a line in a prompt: a
/// call to a tool outside it is refused as an unknown tool. What cannot be read is taken the
/// strict way: the run gets less, never more. A scheduled run (`origin = schedule`) is work a
/// person authorised and keeps every tool in every mode, `off` included. A run for someone the
/// agent does not know (`origin = stranger`) has `tell_creator` and nothing else: no tool that
/// reads or changes data, and none of the plugins'. The cut is made before anything is added, so
/// a tool added later cannot reach it.
pub(super) async fn tools_for(
    db: &Database,
    ctx: &TenantCtx,
    run: &Run,
    runner: &AgentRunner,
    browser: Option<&RunPages>,
    channels: Option<&ChannelHub>,
    machine: &MachineSlot,
) -> jian_runtime::Tools {
    if run.origin == RunOrigin::Stranger {
        return stranger_tools(channels.cloned());
    }
    let depth = db
        .subagent_depth(ctx, &run.thread)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(%error, "could not read a thread's depth; giving the run fewer tools");
            MAX_SUBAGENT_DEPTH
        });
    // The plugins' tools join before the read-only cut: a run that may only suggest keeps the
    // ones their plugin declared `read_only`, and no other.
    let mut tools = standard_tools()
        .with_all(
            runner
                .plugins
                .tools(db, ctx, &run.agent, machine.ready_plugins())
                .await,
        )
        .with_all(people_tools(channels.cloned()));
    if let Some(pages) = browser {
        let asked = run.origin != RunOrigin::Wake;
        tools = tools.with_all(browser_tools(&pages.sessions, asked, pages.on_machine));
    }
    if run.origin == RunOrigin::Wake {
        let mode = db
            .agent_proactivity(ctx, &run.agent)
            .await
            .map_or(Proactivity::Suggest, |config| config.mode);
        if mode != Proactivity::Act {
            tools = tools.read_only();
        }
    }
    if depth > 0 {
        tools = for_a_subagent(tools);
    }
    // A schedule is what the owner asked for, and theirs: a run nobody asked for makes none, or one
    // would make others, and a chat of an outside app is nobody's here.
    let asked = depth == 0 && matches!(run.origin, RunOrigin::Message | RunOrigin::Continue);
    let owner_started = asked && matches!(db.owner_started(ctx, &run.thread).await, Ok(true));
    if !owner_started {
        tools = tools.without(&SCHEDULE_TOOLS);
    } else if matches!(
        db.alone_with_owner(ctx, &run.thread, &run.agent).await,
        Ok(true)
    ) {
        // Workspace skills persist instructions that other agents can read in later runs.
        tools = tools.with(workspace_skills(
            runner.catalog.clone(),
            runner.events.clone(),
        ));
    }
    // A chat of an outside app has only text: nobody there could pick.
    let chat = db.thread_kind(ctx, &run.thread).await;
    if !matches!(chat, Ok(Some(ThreadKind::Dm | ThreadKind::Group))) {
        tools = tools.without(&[ASK]);
    }
    // By what the tenant has, and not by what is on just now: a tool that comes and goes
    // changes the request from its start, and none of it is read from the cache then.
    if machine.ready_plugins().is_empty()
        && machine.several().await
        && db
            .alone_with_owner(ctx, &run.thread, &run.agent)
            .await
            .unwrap_or(false)
    {
        tools = tools.with(machine_tool(depth == 0));
    }
    if depth >= MAX_SUBAGENT_DEPTH {
        tools = tools.without(&SUBAGENT_TOOLS);
    }
    tools
}
