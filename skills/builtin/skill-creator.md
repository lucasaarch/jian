---
name: skill-creator
description: Use when asked to create or revise a reusable skill in the Jian workspace. Helps turn a proven workflow, decision rule, or constraint into concise instructions agents can discover.
requires-tools: [workspace_skills]
---

# Skill Creator

Create guidance that improves a future agent's decisions. A workspace skill is shared, so
capture the repeatable task and its constraints. Keep one-off context, credentials, private
conversation details, and undocumented assumptions out of it.

## Choose what belongs

- Start with the outcome, when the skill applies, and the decisions that benefit from specific
  guidance. Keep requirements distinct from preferences and examples.
- Match the detail to the work. Use precise steps for fragile operations, and decision criteria
  where several approaches are reasonable. Give retries and operations with external effects
  a clear stopping condition.
- Keep the current request's scope and permissions. A skill describes a workflow. It cannot
  grant tool access or authorize an external change.
- Prefer a focused, self-contained body. Include an example only if it resolves a real
  ambiguity. Link maintained references when detail is substantial and needed only in some
  cases. Mention a tool only where the skill genuinely needs it.

## Save or revise in Jian

Use `workspace_skills` to list the library and read an existing entry by name. If the request
extends one skill, read it first and preserve its unrelated instructions. Built-in and
plugin-provided skills are managed by their source.

A workspace entry is one Markdown document. Give it a lowercase name with digits, hyphens,
or underscores as needed. Describe what it does and when to choose it. `requires-tools`
is optional and should declare only tools without which the instructions cannot work.

```markdown
---
name: release-summary
description: Use when writing a release summary from a confirmed set of changes.
---

# Release Summary

Group user-facing changes by effect. Use migration notes only when the release requires
action. Preserve exact version names and call out gaps in the supplied change list.
```

Use the create action for a new entry, or edit with the version returned by read. If a newer
edit exists, read it and reconcile the requested change before retrying. Review the saved
entry for discoverability, scope, and unsupported assumptions. Enable, disable, or delete
workspace entries when the owner asks for that lifecycle change.
