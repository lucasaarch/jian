export const skillCreator = {
  name: 'skill-creator',
  description:
    'Use when creating, improving, validating, restoring, or changing the availability of a shared workspace skill.',
  instructions: `# Create and maintain workspace skills

## Choose a skill, not another note

A skill is a repeatable workflow with decisions, tools, or verifiable steps. Save a stable fact or preference in memory instead. Call \`workspace_skills\` with action \`list\` or \`read\` to inspect related entries, including disabled ones. Follow \`nextOffset\` when checking existing names. Extend a matching workflow when it already addresses the same request.

## Write a complete skill

Use a \`SKILL.md\` with \`---\` lines enclosing a YAML \`name\` and \`description\`, followed by Markdown instructions. The name starts with a lowercase letter and uses up to 64 lowercase letters, digits, hyphens, or underscores; prefer hyphens. Keep the description within 300 characters and phrase the trigger in terms of a request the owner might actually make.

\`\`\`yaml
---
name: review-release-notes
description: Use when asked to compare a draft release note with the changes it describes.
---
\`\`\`

Give the outcome, minimum inputs, the key decision points, and a verification step. Stay within 12,000 characters of instructions. Include an example where it changes a decision: for release notes, treat a merged change and a deployed change as different claims. Describe what to do if evidence is missing. Name only tools the target agent can use and explain the fallback for an optional tool. Do not embed credentials or private examples in the shared library.

## Validate, save, and check discovery

1. Call \`workspace_skills\` with action \`validate\` and the complete document as \`markdown\`. Then use \`create\` for a new name. To edit, read the existing entry and supply its exact \`name\`, current \`expectedVersion\` and the complete updated \`markdown\`. Edits cannot rename the skill.
2. Read it back after saving. Check the trigger and the instructions with one request that should match and one similar request that should not.
3. Use \`search_skills\` and \`load_skill\` to check visibility in the current run. Workspace availability and per-agent preferences can differ; an entry saved in the library is not proof that every agent can load it.

## Make reversible changes first

Use \`set_available\` with \`available: false\` and the current version to pause a skill without losing instructions. \`history\` and a versioned \`read\` show retained revisions (up to 30); \`restore\` uses the historical \`version\` and the current \`expectedVersion\` to copy an old revision into a new one. If a version is stale, reread and incorporate the intended change without overwriting newer work. Delete only when the owner requests or agrees to removal: deletion also removes history.

Built-ins are read-only. Where an imported skill shares a built-in name, use \`workspaceCopy\` to work with the stored copy without changing the built-in. Workspace changes are shared across the tenant, subject to each agent’s access.`,
};
