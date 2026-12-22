import { randomUUID } from 'node:crypto';
import { LEARNING_SESSION_CHANNEL } from '@jian/contracts';
import { expect, it } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime.js';
import { insertMessage } from '../src/sessions/repository.js';
import { mockModel } from './helpers/model.js';
import { testServices } from './helpers/services.js';

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};
const answer = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage,
  warnings: [],
});
const readMemories = (id: string) => ({
  content: [{ type: 'tool-call' as const, toolCallId: id, toolName: 'read_memories', input: '{}' }],
  finishReason: { unified: 'tool-calls' as const, raw: 'tool-calls' },
  usage,
  warnings: [],
});

async function profileWith() {
  const services = await testServices();
  const profile = await services.profiles.createProfile({
    name: 'Atlas',
    instructions: 'Help.',
    // Use a known tokenizer so this fixture exercises learning, without incidental compaction.
    model: { provider: 'openai', modelId: 'gpt-4o-mini', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
    allowShell: true,
  });
  const session = await services.sessions.createSession(profile.id, { title: 'Work' });

  return { services, profile, session };
}

/** A turn that calls `read_memories` this many times, then answers. */
async function turn(
  f: Awaited<ReturnType<typeof profileWith>>,
  toolCalls: number,
  requestKey: string,
) {
  const run = await f.services.runs.submit(f.profile.id, f.session.id, {
    text: 'Prepare the weekly report',
    requestKey,
  });
  let step = 0;
  const model = mockModel({
    doGenerate: async () =>
      step++ < toolCalls ? readMemories(`${requestKey}-${step}`) : answer('Report ready.'),
  });

  await new AgentRuntime(f.services, () => model).execute(f.profile.id, run.id);

  return run;
}

const looks = async (f: Awaited<ReturnType<typeof profileWith>>) => {
  const learning = (await f.services.sessions.sessions(f.profile.id)).find(
    (session) => session.channel === LEARNING_SESSION_CHANNEL,
  );

  return learning
    ? (await f.services.runs.recent(f.profile.id)).filter((run) => run.sessionId === learning.id)
    : [];
};

it('looks back on a turn that did a lot of work, once, with only memories and skills', async () => {
  const f = await profileWith();

  await turn(f, 2, 'small');
  expect(await looks(f)).toEqual([]);

  await turn(f, 10, 'big');
  const [look] = await looks(f);

  expect(look?.input).toMatch(/^\[Learning\] Looking back at a turn with 10 tool calls/);
  expect(look?.input).toContain('Tools, in order: read_memories');

  // Another big turn within the cooldown is not looked back on again.
  await turn(f, 12, 'bigger');
  expect(await looks(f)).toHaveLength(1);

  // The look back itself sees memory and skill tools only, and asks for no further look.
  let offered: string[] = [];
  const reviewer = mockModel({
    doGenerate: async (options) => {
      offered = (options.tools ?? []).map((tool) => tool.name);

      return answer('Nothing to keep.');
    },
  });

  await new AgentRuntime(f.services, () => reviewer).execute(f.profile.id, look?.id as string);

  expect((await f.services.runs.run(f.profile.id, look?.id as string)).status).toBe('completed');
  expect(offered).toContain('create_skill');
  expect(offered).toContain('remember');
  expect(offered).not.toContain('run_command');
  expect(offered).not.toContain('send_session_message');
  expect(await looks(f)).toHaveLength(1);
});

it('tells the agent how full its context is when the turn starts', async () => {
  const f = await profileWith();
  const run = await f.services.runs.submit(f.profile.id, f.session.id, {
    text: 'Hello',
    requestKey: 'context',
  });
  const { messages } = await f.services.contexts.context(run, []);

  expect(messages.at(-2)?.content).toMatch(
    /Context: this turn starts at about [\d,]+ tokens, \d+% of the way to [\d,]+, where Jian summarises/,
  );
});

it('reads each look back alone, without the looks back before it', async () => {
  const f = await profileWith();
  const learning = await f.services.sessions.learningSession(f.profile.id);
  await insertMessage(f.services.store.db, {
    id: randomUUID(),
    profileId: f.profile.id,
    sessionId: learning.id,
    role: 'assistant',
    content: `earlier-look-back ${'old review '.repeat(200)}`,
    createdAt: '2026-10-30T09:00:00.000Z',
  });
  const run = await f.services.runs.submit(f.profile.id, learning.id, {
    text: '[Learning] Looking back at a new turn',
    requestKey: 'look-alone',
  });
  const prompts: string[] = [];
  const model = mockModel({
    doGenerate: async (options) => {
      prompts.push(JSON.stringify(options.prompt));
      return answer('Nothing to keep.');
    },
  });

  await new AgentRuntime(f.services, () => model).execute(f.profile.id, run.id);

  expect(prompts.at(-1)).toContain('Looking back at a new turn');
  expect(prompts.join('')).not.toContain('earlier-look-back');
});

it('writes a typed connection from the conversation after searching existing memories', async () => {
  const { profile, services, session } = await profileWith();
  await services.memories.remember(profile.id, {
    key: 'atlas',
    content: 'Atlas is the navigation project.',
    expectedVersion: 0,
  });
  const run = await services.runs.submit(profile.id, session.id, {
    text: 'Remember that Nora leads Atlas.',
    requestKey: 'graph-link',
  });
  let step = 0;
  const model = mockModel({
    doGenerate: async () => {
      switch (step++) {
        case 0:
          return readMemories('lookup');
        case 1:
          return {
            ...readMemories('save'),
            content: [
              {
                type: 'tool-call' as const,
                toolCallId: 'save',
                toolName: 'remember',
                input: JSON.stringify({
                  key: 'nora',
                  content: 'Nora is the lead.',
                  kind: 'person',
                  expectedVersion: 0,
                  connections: [{ target: 'atlas', relation: 'works_on' }],
                }),
              },
            ],
          };
        default:
          return answer('Recorded.');
      }
    },
  });
  await new AgentRuntime(services, () => model).execute(profile.id, run.id);
  expect((await services.memories.browse(profile.id, { focus: 'nora' })).edges).toMatchObject([
    { source: 'nora', target: 'atlas', relation: 'works_on' },
  ]);
  expect((await services.memories.evidence(profile.id, 'nora'))[0]).toMatchObject({
    runId: run.id,
    sessionId: session.id,
  });
});
