export const skillCreator = {
  name: 'skill-creator',
  description:
    'Use when asked to create, inspect, improve, enable, disable, restore, merge, or remove a reusable skill.',
  instructions: `# Create and maintain skills

Use \`workspace_skills\` to manage the shared library. Use \`search_skills\` and \`load_skill\` to see what an agent can discover and follow in its current run.

- Use a skill for a repeatable workflow with decisions, tools, or verification steps. Use memory for facts and preferences. Keep one skill per job.
- List and read related skills first, including disabled ones. Extend the existing skill when its purpose fits. Preserve its scope, examples that still apply, and the owner's choices.
- Write a complete SKILL.md with a YAML header delimited by lines containing \`---\`, and Markdown instructions after it. The header has \`name\` and \`description\`. The name starts with a lowercase letter and uses up to 64 lowercase letters, digits, hyphens or underscores. Prefer hyphens for new names. The description has up to 300 characters. Describe the user's likely wording and the situations that should trigger it.
- In the body, give the outcome, essential inputs, decisions, and how to verify success or recover from failure. Prefer a short concrete example when it removes ambiguity. Stay within 12,000 characters. Refer only to capabilities the target agent can use and explain how to proceed when optional tools are unavailable. Keep credentials and private examples out of shared skills.

Example header:

\`\`\`yaml
---
name: review-release-notes
description: Use when asked to check a draft release note against the changes it describes.
---
\`\`\`

Run \`validate\` on the finished document. Create it or edit it with the version returned by \`read\`. Edit keeps the exact name. If a version is stale, read the newer version, merge only the requested changes and retry. After saving, read it back and check its trigger, instructions, and availability against a realistic request.

Use \`set_available\` to pause a workflow while keeping its content. Use \`history\` and versioned \`read\` to inspect up to 30 retained versions. \`restore\` copies a version into a new revision. Delete only when the owner requests removal or explicitly agrees to it. Deletion removes the skill and its history. Check persistent changes before reporting them. Built-ins are read-only. If an imported skill shares a built-in name, \`workspaceCopy\` lets you manage the stored copy. Changes to workspace skills apply to all agents in the tenant.`,
};
