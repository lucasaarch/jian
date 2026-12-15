import { expect } from 'vitest';
import { instructionTools } from '../../../src/core/agents/instruction-tools.js';
import { UpdateAgent } from '../../../src/core/agents/update-agent.js';
import type { Logger } from '../../../src/core/ports/index.js';
import { PostgresAgentRepository } from '../../../src/platform/database/postgres-agent-repository.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';

export async function expectAgentInstructions(database: PostgresDatabase, logger: Logger) {
  const repo = new PostgresAgentRepository({ database });
  const update = new UpdateAgent({ agentRepository: repo, logger });
  const initial = {
    name: 'Fern',
    avatar: 'bot:shape=orb',
    role: 'writing-partner' as const,
    instructions: 'Use metric units.\nKeep examples short.',
  };
  const agent = await repo.create('local', initial);
  const other = await repo.create('local', { ...initial, name: 'Brook' });
  function tools(tenantId: string) {
    const scoped = instructionTools(repo, update, tenantId, agent.id);
    const run = async (name: string, input: unknown) => {
      const tool = scoped.find((entry) => entry.spec.name === name);
      if (!tool) throw new Error('Missing instruction tool.');
      return tool.execute(input);
    };
    return {
      read: () => run('read_instructions', {}),
      write: (input: unknown) => run('update_instructions', input),
    };
  }
  const { read, write } = tools('local');
  const first = await read();
  expect(first).toEqual({ instructions: initial.instructions, version: 1 });
  const change = {
    action: 'edit',
    match: 'metric',
    text: 'imperial',
    expectedVersion: first.version,
  };
  await expect(tools('another').read()).resolves.toHaveProperty('error');
  await expect(tools('another').write(change)).resolves.toHaveProperty('error');
  await expect(write({ ...change, agentId: other.id })).resolves.toHaveProperty('error');
  await expect(write({ ...change, match: 'e' })).resolves.toHaveProperty('error');
  await expect(write({ ...change, match: '' })).resolves.toHaveProperty('error');
  await expect(write({ ...change, text: null })).resolves.toHaveProperty('error');
  await expect(write({ ...change, text: 'x'.repeat(20001) })).resolves.toHaveProperty('error');
  await expect(read()).resolves.toEqual(first);
  await update.execute({
    tenantId: 'local',
    id: agent.id,
    changes: { instructions: 'Use metric units.\nPreserve source links.' },
  });
  await expect(write(change)).resolves.toHaveProperty('error');
  const current = await read();
  const [a, b] = await Promise.all([
    write({ ...change, expectedVersion: current.version }),
    write({ ...change, expectedVersion: current.version }),
  ]);
  expect([a, b].filter((x) => x.saved)).toHaveLength(1);
  expect([a, b].filter((x) => x.error)).toHaveLength(1);
  expect(await repo.find('local', agent.id)).toMatchObject({
    ...initial,
    instructions: 'Use imperial units.\nPreserve source links.',
  });
  expect(await repo.find('local', other.id)).toMatchObject({ ...initial, name: 'Brook' });
  const result = await write({
    action: 'replace',
    match: '',
    text: '  Check spelling.  ',
    expectedVersion: (await read()).version,
  });
  expect(await read()).toMatchObject({ instructions: 'Check spelling.', version: result.version });
  await expect(
    write({ action: 'clear', match: null, text: '', expectedVersion: result.version }),
  ).resolves.toMatchObject({
    saved: true,
    characters: 0,
  });
  const empty = await read();
  expect(empty).toMatchObject({ instructions: '' });
  await expect(
    write({
      action: 'append',
      match: 'unused',
      text: 'Keep it short.',
      expectedVersion: empty.version,
    }),
  ).resolves.toMatchObject({ saved: true });
  expect(await read()).toMatchObject({ instructions: 'Keep it short.' });
  await repo.delete('local', agent.id);
  await repo.delete('local', other.id);
}
