const memoryKeeping = {
  name: 'memory-keeping',
  description:
    'Use when saving, finding, or tidying an agent memory, or deciding whether a detail should be permanent or flash.',
  instructions: `# Memory keeping

Discover memory tools with \`search_memory_tools\`. Use \`call_memory_tool\` with an exact ID from the results.

- Store facts and preferences that will change what you do in later conversations. Include the reason for decisions and enough context to read the entry on its own. Keep one subject per key.
- Use a permanent memory for durable preferences, decisions, and corrections. Use a flash memory for work in progress, such as a pull request awaiting review. Flash memories expire in 1–24 hours, with a default of 24.
- Keep credentials, guesses, and details that only matter in the current conversation out of memories.
- Search with \`memory.read_memories\`, then read a match in full with \`memory.get_memory\`. Choose a short subject key with lowercase letters, digits, dashes, or underscores.
- \`memory.remember\` creates a memory at \`expectedVersion: 0\` and updates at the version you read. Keep Markdown focused and under 4,000 characters. If the version changed, read the new version and merge your change.
- Omit the flash fields on an edit to keep the lifetime. Set \`flash: true\` to start a flash timer or renew a flash memory. Set \`flash: false\` to promote a flash memory. Put passing details about a permanent entry under a separate key.
- \`memory.link_memories\` makes two related notes available together during recall. Recall follows a single link. Use \`memory.unlink_memories\` if the notes no longer belong together.
- Use \`memory.forget_memory\` with the current version for an obsolete or merged entry. Say a change happened after the tool confirms it.

Relevant active memories may appear with a turn. Use the memory tools when you need to verify a recall or find a related entry. The owner can open Memories from the agent menu, then select a card to read or edit Markdown in the Inspector.`,
};

export const memoryToolGuidance =
  'Your memories are shared by this agent’s conversations. Discover the available memory tools with search_memory_tools. Read the memory-keeping skill for when and how to keep a memory.';

export function memoryKeepingSkill(programs: boolean) {
  const program = programs
    ? '\n\nUse `run_memory_program` for several calls or to return selected fields from a large read. Declare the exact memory tool IDs, then use `mcp.call(id, args)` inside QuickJS.'
    : '';
  return { ...memoryKeeping, instructions: memoryKeeping.instructions + program };
}
