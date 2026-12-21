import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availableBuiltinSkills } from './builtins.js';

test('memory-keeping saves durable context proactively and keeps it out of Instructions', () => {
  const memory = availableBuiltinSkills(new Set(['remember'])).find(
    ({ name }) => name === 'memory-keeping',
  );
  assert.ok(memory);
  assert.match(memory.instructions, /proactively/i);
  assert.match(memory.instructions, /explicit request/i);
  assert.match(memory.instructions, /project state/i);
  assert.match(memory.instructions, /read_memories/i);
  assert.match(memory.instructions, /do not automatically save sensitive personal information/i);
  assert.match(memory.instructions, /clear request to retain it/i);
  assert.match(memory.instructions, /requests not to save information or to forget it/i);

  const instructions = availableBuiltinSkills(new Set(['update_instructions'])).find(
    ({ name }) => name === 'agent-instructions',
  );
  assert.ok(instructions);
  assert.match(instructions.instructions, /explicitly asks/i);
  assert.match(instructions.instructions, /memory/i);
});
