//! Superpowers' software-development workflows as Jian plugin-owned skills.
//!
//! This crate provides guidance only: it has no tools, accounts, network access, or local
//! processes. Its skills complement the active workspace's instructions and available tools.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_plugin_api::{
    AccountContext, AccountRef, Permission, Plugin, PluginSkill, ToolDef, ToolError,
};
use serde_json::Value;

const SKILLS: &[PluginSkill] = &[
    PluginSkill {
        name: "brainstorming",
        display_name: "Brainstorming",
        description: "Clarify the desired outcome before shaping a substantial or ambiguous change.",
        requires_tools: &[],
        instructions: "# Brainstorming\n\nUse this when a substantial change has unresolved product or design choices. First inspect the request, relevant code, and existing project guidance; do not ask for facts already available there. Identify the user outcome, constraints, and the most consequential open choice. Ask a focused question only when its answer would materially change the design and cannot be inferred. Otherwise state a reasonable assumption and continue. For a clear, bounded change or an explicitly authorized implementation, skip ceremony and do the work. Keep proposed designs concise and preserve the user's scope and authorization.",
    },
    PluginSkill {
        name: "test-driven-development",
        display_name: "Test-Driven Development",
        description: "Use a failing behavioral check to guide code changes when project policy calls for tests.",
        requires_tools: &[],
        instructions: "# Test-driven development\n\nFor a behavior change where tests are appropriate and permitted by the user's and repository's instructions, write the smallest check that captures the requested outcome. Run it and confirm it fails for the expected reason, make the narrowest implementation that passes, then refactor while keeping the check green. Prefer externally observable behavior over tests that mirror implementation details. If local policy or the user says not to add or run tests, follow that instruction and report the verification that was actually performed. Do not claim a test passed unless it ran successfully.",
    },
    PluginSkill {
        name: "systematic-debugging",
        display_name: "Systematic Debugging",
        description: "Find the cause of a reproducible failure before changing code.",
        requires_tools: &[],
        instructions: "# Systematic debugging\n\nUse this for a bug, failing check, or unexpected result. Capture the exact symptom and a reliable reproduction first. Trace the failing path and compare expected with actual state at useful boundaries. Form a specific cause that explains the evidence, then test that cause with the smallest safe experiment. Fix the cause rather than hiding the symptom, and recheck the original reproduction. If evidence does not distinguish likely causes, gather the missing observation instead of stacking speculative changes. Keep unrelated cleanup out of the fix.",
    },
    PluginSkill {
        name: "verification-before-completion",
        display_name: "Verification Before Completion",
        description: "Check the requested outcome and report concrete evidence before declaring work done.",
        requires_tools: &[],
        instructions: "# Verification before completion\n\nBefore saying a change is complete, match the verification to what changed: inspect the final diff, run the relevant permitted check, or confirm the observable UI or behavior when available. Read the command's result; starting a command is not evidence that it passed. Report what changed, what you verified, and any material check that could not run. Do not overstate visual, integration, or production behavior based only on a compile or unit test.",
    },
];

/// Registers the Superpowers guidance plugin.
#[must_use]
pub fn plugins() -> Vec<Arc<dyn Plugin>> {
    vec![Arc::new(Superpowers)]
}

struct Superpowers;

impl Plugin for Superpowers {
    fn id(&self) -> &'static str {
        "superpowers"
    }

    fn name(&self) -> &'static str {
        "Superpowers"
    }

    fn description(&self) -> &'static str {
        "Composable software development skills for design, testing, debugging, and verification."
    }

    fn skills(&self) -> &'static [PluginSkill] {
        SKILLS
    }

    fn kinds(&self) -> &'static [&'static str] {
        &[]
    }

    fn permissions(&self) -> &'static [Permission] {
        &[]
    }

    fn tools(&self, _account: &AccountRef) -> Vec<ToolDef> {
        Vec::new()
    }

    fn call<'a>(
        &'a self,
        _ctx: &'a AccountContext<'a>,
        tool: &'a str,
        _input: &'a Value,
    ) -> BoxFuture<'a, Result<String, ToolError>> {
        Box::pin(async move {
            Err(ToolError::new(format!(
                "Superpowers has no tool named `{tool}`"
            )))
        })
    }
}
