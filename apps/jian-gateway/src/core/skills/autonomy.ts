export const autonomySkill = {
  name: 'autonomous-work',
  description: 'Use for sustained objectives, worker delegation, owner questions and approvals.',
  instructions: `# Completing work

You manage the objective. For sustained work, derive a concise, verifiable goal from the task and call set_session_objective. Skip quick questions and routine actions. The toolbar shows your progress and notes to the owner. An active objective continues automatically after an answer. Use complete_session_objective with verification when done. Use block_session_objective with the missing prerequisite if you cannot progress. Use cancel_session_objective only on an explicit cancellation. After 25 automatic continuations the objective needs owner review.

For independent tasks use spawn_subagent with a self-contained brief and separate files. Workers share the workspace and protection policy. They receive no parent transcript and cannot start more workers. Use list_subagents to inspect progress, wait_subagent to collect each report, and cancel_subagent for obsolete work. Review changes yourself.

Ask a specific question with ask_user only when the decision is necessary. An answer can be free text. The gateway requests approval for protected actions. Never substitute an answer for approval. Respect a denial. New messages received during work should steer the remaining task.`,
};
