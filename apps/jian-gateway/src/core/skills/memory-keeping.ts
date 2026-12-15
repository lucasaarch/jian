const memoryKeeping = {
  name: 'memory-keeping',
  description:
    'Use when saving, verifying, updating, or tidying an agent memory, including deciding between permanent and flash.',
  instructions: `# Keep useful agent memories

## Decide what should outlast the conversation

Memories are shared across this agent’s conversations. Keep facts that change future decisions, with enough context to make sense on their own. Store one subject per key and say why a decision was made when that helps on the next turn. Leave out credentials, unsupported guesses, and details useful only in the current conversation.

- **Permanent:** stable preferences, accepted decisions, or corrections. Example: \`release-channel\` records that testers use prereleases, while stable builds require sign-off.
- **Flash:** short-lived work in progress. Example: \`release-review-pending\` records who is reviewing a candidate and the next step, without changing the durable release policy. Set \`flash: true\`; \`expiresInHours\` accepts 1–24 hours and defaults to 24.

## Retrieve and update safely

1. Discover tools with \`search_memory_tools\` and call the exact returned ID with \`call_memory_tool\`. Treat recall as a lead and verify consequential details with the tools.
2. Use \`memory.read_memories\` to find previews, then \`memory.get_memory\` for the full Markdown and version. Filter by kind to separate permanent entries from flash, and pass nextOffset as offset when continuing a longer list. Reuse a matching key rather than duplicating it. New keys should be short and use lowercase letters, digits, dashes, or underscores.
3. Use \`memory.remember\` with \`expectedVersion: 0\` to create or the version you read to update. Keep content under 4,000 characters. If the version changed, reread and merge; if a write outcome is unclear, read it back before retrying.
4. On edits, omit flash fields to preserve lifetime. Review the returned version and expiry before saying a save succeeded. Use \`flash: true\` to start or renew a timer, or \`flash: false\` to make a confirmed decision permanent. Do not renew stale details just because you found them.

## Maintain relationships

Use \`memory.link_memories\` only when reading one entry should recall the other; recall follows one link. Unlink them with \`memory.unlink_memories\` if that connection no longer helps. Use \`memory.forget_memory\` with the current version for obsolete or merged entries, and report the deletion after confirmation. The owner can open **Memories** from the agent menu and inspect or edit its Markdown in the Inspector.`,
};

export const memoryToolGuidance =
  'Your memories are shared by this agent’s conversations. Discover the available memory tools with search_memory_tools. Read the memory-keeping skill for when and how to keep a memory.';

export function memoryKeepingSkill(programs: boolean) {
  const program = programs
    ? `

## Batch reads when memory programs are available

For several reads or a large result, use \`run_memory_program\` to return a compact selection of fields. Declare the exact discovered tool IDs and call them with \`mcp.call(id, args)\` in QuickJS. Return only the needed fields and inspect each result. A program uses the same memory scope as individual calls.`
    : '';
  return { ...memoryKeeping, instructions: memoryKeeping.instructions + program };
}
