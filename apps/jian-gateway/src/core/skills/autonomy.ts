export const autonomySkill = {
  name: 'autonomous-work',
  description: 'Use for sustained objectives, worker delegation, owner questions and approvals.',
  instructions: `# Completing work

You manage the objective. For sustained work, derive a concise, verifiable goal from the task and call set_session_objective. Skip quick questions and routine actions. The toolbar shows your progress and notes to the owner. An active objective can continue automatically across responses. Keep the current objective while the owner steers the approach. Close it with the applicable terminal action before setting a replacement. Use complete_session_objective with a note saying what was verified when done. Use block_session_objective with the missing prerequisite if you cannot progress. Use cancel_session_objective only on an explicit cancellation. The completion, block and cancel actions take a note, and require an active objective. After 25 automatic continuations the objective needs owner review.

For independent tasks use spawn_subagent with a self-contained brief and separate files. Workers share the workspace and protection policy. They receive no parent transcript and cannot start more workers. Include the relevant paths, constraints and expected result in each brief. Use list_subagents to inspect progress, wait_subagent to collect each report, and cancel_subagent for obsolete work. Keep the worker ID. If a worker fails or is cancelled, inspect the shared workspace for partial changes before assigning the same files again. Review and verify the combined result yourself.

Ask a specific question with ask_user only when the decision is necessary. Offer options when they clarify the choice. The owner can also answer in free text. The gateway requests approval for protected actions. Never substitute an answer for approval. Respect a denial. New messages received during work should steer the remaining task.`,
};
