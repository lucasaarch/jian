//! The agent loop: turns, tool calls and context compaction.
//!
//! It drives a conversation by asking `jian-llm` for the next step and `jian-exec` to carry out
//! what the model asks for, and it saves the outcome through `jian-store`. It holds the order of
//! events in a turn and nothing else: it neither talks to a provider's API, nor spawns a process,
//! nor serves HTTP. `jian-server` starts it.
//!
//! It holds what a turn reads before it starts (the context, [`build_context`], and the
//! compaction that keeps it small, [`Compactor`]), the tools ([`Tool`], [`standard_tools`]) and
//! the loop itself ([`Runner`]).

mod catalog;
mod compact;
mod context;
mod doing;
mod families;
mod file_ops;
mod guard;
mod in_run;
mod patch;
mod plan;
mod prompt;
mod recall;
mod results;
mod run;
mod script_ops;
mod search;
mod signature;
mod tool;
mod tools;
mod wake;
mod words;

pub use compact::{
    CLAIM_TTL_MS, CompactError, Compacted, Compactor, THREAD_COMPACT_KIND, queue_compaction_if_due,
};
pub use context::{
    BYTES_PER_TOKEN, Context, History, PAGE, SUMMARY_AT_PERCENT, SUMMARY_FROM_PERCENT,
    StoreHistory, build_context, estimate_tokens, should_compact,
};
pub use families::{ARTIFACTS, BROWSER, COMPUTER, LATER, PEOPLE, SHARING};
pub use guard::Guarded;
pub use run::{
    Activity, ModelRef, Outcome, RUN_KIND, RunConfig, RunEvent, RunEvents, Runner, system_now_ms,
};
pub use tool::{Family, MachineSlot, Tool, ToolEnv, Tools};
pub use tools::artifact_tools::{ARTIFACT_TOOLS, ArtifactEvent};
pub use tools::ask_tools::ASK;
#[cfg(feature = "machines")]
pub use tools::machine_tools::{USE_MACHINE, machine_tool};
pub use tools::objective_tools::{OBJECTIVE_TOOLS, is_objective_tool};
pub use tools::schedule_tools::SCHEDULE_TOOLS;
pub use tools::standard_tools;
pub use tools::subagent_tools::{
    MAX_RUNNING_SUBAGENTS, MAX_SUBAGENT_DEPTH, SUBAGENT_TOOLS, queue_resume, queue_run,
};
pub use tools::summary_tools::SUMMARIZE;
pub use tools::wake_tools::WAKE_TOOLS;
pub use wake::{Decider, Decision, WAKE_KIND, WakeError};
