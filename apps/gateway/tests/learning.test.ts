import { randomUUID } from 'node:crypto';
import { LEARNING_SESSION_CHANNEL } from '@jian/contracts';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime.js';
import { createApp } from '../src/app.js';
import { splitReview } from '../src/context/compaction.js';
import { rows } from '../src/memories/graph.js';
import { insertMessage } from '../src/sessions/repository.js';
import { isSummary, mockModel } from './helpers/model.js';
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

it('does not trigger a paid review for simple acknowledgements', async () => {
  const f = await profileWith();
  for (let index = 0; index < 4; index++) {
    const run = await f.services.runs.submit(f.profile.id, f.session.id, {
      text: 'Thanks',
      requestKey: `ack-${index}`,
    });
    const model = mockModel({ doGenerate: async () => answer('You are welcome.') });
    await new AgentRuntime(f.services, () => model).execute(f.profile.id, run.id);
  }
  await f.services.learning.tick();
  expect(await looks(f)).toEqual([]);
});

it('does not start reviews based on the number or age of routine turns', async () => {
  const f = await profileWith();
  for (let index = 0; index < 4; index++) await turn(f, 0, `batch-${index}`);
  await f.services.store.db.execute(
    sql`update learning_experiences set created_at=now()-interval '31 minutes' where profile_id=${f.profile.id}`,
  );
  await f.services.learning.tick();
  expect(await looks(f)).toEqual([]);
});

it.each([true, false])(
  'saves the checkpoint and reviews only grounded hints (match: %s)',
  async (matched) => {
    const f = await profileWith();
    const p = f.profile.id;
    const send = async (text: string, key: string) => {
      const run = await f.services.runs.submit(
        p,
        f.session.id,
        { text, requestKey: key },
        { ownerMessage: true },
      );
      const model = mockModel({
        doGenerate: async (options) =>
          isSummary(options)
            ? answer(
                'Keep the report format.\nJIAN_REVIEW ' +
                  JSON.stringify([
                    matched ? 'Always group reports by region' : 'Unsupported fabricated text',
                  ]),
              )
            : answer('Done.'),
      });
      await new AgentRuntime(f.services, () => model).execute(p, run.id);
      return run.id;
    };
    const first = await send(
      `Always group reports by region. ${'Report data. '.repeat(250)}`,
      'source',
    );
    const second = await send(`Show the preview. ${'Preview data. '.repeat(200)}`, 'other');
    await send('/compact', 'compact');
    expect((await f.services.sessions.session(p, f.session.id)).summary).toBe(
      'Keep the report format.',
    );
    await f.services.learning.tick();
    const reviews = await looks(f);
    expect(reviews).toHaveLength(matched ? 1 : 0);
    if (matched) {
      expect(reviews[0]?.input).toContain(first);
      expect(reviews[0]?.input).not.toContain(second);
    }
  },
);

it('discards ambiguous or invalid review hints without losing the summary', () => {
  const sources = [
    { runId: 'first', text: 'Keep the standard format for invoices.' },
    { runId: 'second', text: 'Keep the standard format for reports.' },
  ];
  for (const hint of ['["Keep the standard format"]', '[invalid]', '{}']) {
    const result = splitReview(`Keep this checkpoint.\nJIAN_REVIEW ${hint}`, sources);
    expect(result.summary).toBe('Keep this checkpoint.');
    expect(result.ids.size).toBe(0);
  }
});

it('promotes a queued routine turn when the owner asks to review its history', async () => {
  const f = await profileWith();
  const source = await turn(f, 0, 'manual');
  const token = 'synthetic-review-history-test-token';
  const app = createApp({ ...f.services, token, logger: false });
  try {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/profiles/${f.profile.id}/learning/history`,
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId: f.session.id },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ queued: 1 });
    await f.services.learning.tick();
    const [review] = await looks(f);
    if (!review) throw new Error('Missing owner-requested review');
    expect(review.input).toContain(source.id);
    expect(
      await reviewCall(f, review, 'read_experience', {
        item: `run:${source.id}`,
        offset: 0,
        preview: true,
      }),
    ).toMatchObject({ nextOffset: null });
  } finally {
    await app.close();
  }
});

it('allows a screened routine turn to be discarded without authorizing learning writes', async () => {
  const f = await profileWith();
  const source = await turn(f, 0, 'preview');
  const other = await turn(f, 0, 'unchecked');
  const review = await f.services.learning.schedule(f.profile.id, source.id);
  if (!review) throw new Error('Missing review');
  const item = `run:${source.id}`;
  expect(
    await reviewCall(f, review, 'read_experience', { item, offset: 0, preview: true }),
  ).toMatchObject({
    status: 'preview',
    request: 'Prepare the weekly report',
    answer: 'Report ready.',
  });
  await expect(
    reviewCall(f, review, 'learning_candidate', {
      topic: 'weekly-report',
      kind: 'procedure',
      detail: 'Prepare a weekly report.',
      sourceRunId: source.id,
      validated: true,
    }),
  ).rejects.toThrow('Read source');
  expect(await reviewCall(f, review, 'finish_review', { item, outcome: 'analyzed' })).toMatchObject(
    { status: 'read_required' },
  );
  expect(
    await reviewCall(f, review, 'finish_review', {
      item,
      outcome: 'discarded',
      usefulMemories: ['any-memory'],
      validated: true,
    }),
  ).toMatchObject({ status: 'read_required' });
  expect(
    await reviewCall(f, review, 'finish_review', { item: `run:${other.id}`, outcome: 'discarded' }),
  ).toMatchObject({ status: 'read_required' });
  expect(
    await reviewCall(f, review, 'finish_review', { item, outcome: 'discarded' }),
  ).toMatchObject({
    status: 'finished',
    outcome: 'discarded',
  });
});

it('looks back on a turn that did a lot of work, once, with only memories and skills', async () => {
  const f = await profileWith();

  await turn(f, 2, 'small');
  expect(await looks(f)).toEqual([]);

  const big = await turn(f, 10, 'big');
  await f.services.learning.schedule(f.profile.id, big.id);
  const [look] = await looks(f);

  expect(look?.input).toContain(big.id);
  const bigger = await turn(f, 12, 'bigger');
  await f.services.learning.schedule(f.profile.id, bigger.id);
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

it('only lets the owner look up an existing learning thread for the requested agent', async () => {
  const { services, profile } = await profileWith();
  const other = await services.profiles.createProfile({ name: 'Morgan' });
  const token = 'synthetic-test-token-at-least-32-characters';
  const app = createApp({ ...services, token, logger: false });
  const url = (id: string) => `/v1/profiles/${id}/learning-session`;
  const get = (id: string) =>
    app.inject({ url: url(id), headers: { authorization: `Bearer ${token}` } });
  try {
    expect((await app.inject({ url: url(profile.id) })).statusCode).toBe(401);
    expect((await get(profile.id)).json()).toEqual({ sessionId: null });
    expect(await services.sessions.sessions(profile.id)).toHaveLength(1);
    const session = await services.sessions.learningSession(profile.id);
    expect((await get(profile.id)).json()).toEqual({ sessionId: session.id });
    expect((await get(other.id)).json()).toEqual({ sessionId: null });
    expect((await get(randomUUID())).statusCode).toBe(404);
    expect((await services.sessions.overview(profile.id)).map((item) => item.id)).not.toContain(
      session.id,
    );
  } finally {
    await app.close();
  }
});

async function reviewCall(
  f: Awaited<ReturnType<typeof profileWith>>,
  review: import('@jian/contracts').Run,
  name: string,
  args: unknown,
) {
  const { reviewTools } = await import('../src/learning/tools.js');
  const definition = reviewTools(f.services.store, review)[name] as unknown as {
    execute: (input: unknown) => Promise<unknown>;
  };
  return definition.execute(args);
}

it('recovers unacknowledged nodes after a completed review, without any new conversation', async () => {
  const f = await profileWith(),
    p = f.profile.id;
  await f.services.memories.remember(p, {
    key: 'atlas',
    content: 'Navigation project',
    expectedVersion: 0,
  });
  await f.services.learning.schedule(p);
  const [look] = await looks(f);
  expect(look?.input).toContain('memory:atlas');
  if (!look) throw new Error('No review');
  expect(
    await reviewCall(f, look, 'finish_review', { item: 'memory:atlas', outcome: 'analyzed' }),
  ).toMatchObject({
    status: 'read_required',
    next: { tool: 'read_experience', input: { item: 'memory:atlas', offset: 0 } },
  });
  await new AgentRuntime(f.services, () =>
    mockModel({ doGenerate: async () => answer('Nothing to keep.') }),
  ).execute(p, look.id);
  await f.services.store.db.execute(sql`update memory_jobs set available_at=now()`);
  const retry = await f.services.learning.schedule(p);
  if (!retry) throw new Error('No retry');
  expect(retry.id).not.toEqual(look.id);
  expect(
    await reviewCall(f, retry, 'read_experience', { item: 'memory:atlas', offset: 0 }),
  ).toMatchObject({ nextOffset: null });
  await expect(
    f.services.memories.remember(
      p,
      {
        key: 'atlas',
        content: 'Navigation project',
        expectedVersion: 1,
        kind: 'preference',
      },
      retry.sessionId,
      retry.id,
    ),
  ).rejects.toMatchObject({ statusCode: 403 });
  await reviewCall(f, retry, 'finish_review', { item: 'memory:atlas', outcome: 'analyzed' });
  expect(await rows(f.services.store.db, sql`select key from memory_jobs`)).toHaveLength(0);
});

it('requires a fully read source and prevents internal confirmations and stale resurrection', async () => {
  const f = await profileWith(),
    p = f.profile.id;
  await f.services.decisions.updateSettings({ uses: { learning: false } });
  const old = await turn(f, 0, 'old'),
    current = await turn(f, 0, 'current');
  const review = await f.services.learning.schedule(p, current.id);
  if (!review) throw new Error('Missing review without Jev');
  const input = { key: 'atlas', content: 'Navigation project', expectedVersion: 0 };
  const write = (sourceRunId?: string) =>
    f.services.memories.remember(p, { ...input, sourceRunId }, review.sessionId, review.id);
  await expect(write(current.id)).rejects.toThrow();
  await reviewCall(f, review, 'read_experience', { item: `run:${current.id}`, offset: 0 });
  await expect(write(old.id)).rejects.toThrow();
  const memory = await write(current.id);
  await expect(
    f.services.memories.remember(
      p,
      { ...input, change: 'confirm', expectedVersion: 1 },
      review.sessionId,
      review.id,
    ),
  ).rejects.toThrow();
  expect((await f.services.memories.get(p, input.key)).importance).toEqual(memory.importance);
  await f.services.memories.forget(p, 'atlas');
  await expect(write(current.id)).rejects.toThrow();
});

it('paginates large original evidence, authorizes reports and restores a skill as a new version', async () => {
  const f = await profileWith(),
    p = f.profile.id;
  const token = 'synthetic-test-token-at-least-32-characters',
    headers = { authorization: `Bearer ${token}` };
  const app = createApp({ ...f.services, token, logger: false });
  const base = `/v1/profiles/${p}`;
  try {
    const source = await f.services.runs.submit(p, f.session.id, {
      text: `Remember ${'workflow '.repeat(780)}last detail`,
      requestKey: 'large',
    });
    await new AgentRuntime(f.services, () =>
      mockModel({ doGenerate: async () => answer('OK') }),
    ).execute(p, source.id);
    const review = await f.services.learning.schedule(p, source.id);
    if (!review) throw new Error('Missing priority review');
    const item = `run:${source.id}`;
    let input = '',
      offset: number | null = 0;
    do {
      const page = (await reviewCall(f, review, 'read_experience', { item, offset })) as {
        data: string;
        nextOffset: number | null;
      };
      if (offset === 0) {
        expect(page.nextOffset).not.toBeNull();
        expect(
          await reviewCall(f, review, 'finish_review', { item, outcome: 'analyzed' }),
        ).toMatchObject({
          status: 'read_required',
          next: { tool: 'read_experience', input: { item, offset: page.nextOffset } },
        });
      }
      input += page.data;
      offset = page.nextOffset;
    } while (offset !== null);
    expect(JSON.parse(input).request).toBe(source.input);
    await reviewCall(f, review, 'finish_review', { item, outcome: 'discarded', appliedSkills: [] });
    expect((await app.inject({ url: `${base}/learning/reviews` })).statusCode).toBe(401);
    const reports = await app.inject({ url: `${base}/learning/reviews`, headers });
    expect(reports.json()).toMatchObject([
      {
        id: review.id,
        pending: 0,
        items: { turns: 1, memories: 0, skills: 0 },
        sources: [{ runId: source.id, title: 'Work', startedAt: expect.any(String) }],
      },
    ]);
    const library = f.services.skillLibrary(p);
    await library.create({ name: 'check', instructions: 'Read first', description: 'Check' });
    await library.update('check', { instructions: 'Read twice', expectedVersion: 1 });
    const restore = () =>
      app.inject({
        method: 'POST',
        url: `${base}/skills/check/restore`,
        headers,
        payload: { version: 1, expectedVersion: 2 },
      });
    expect((await restore()).json()).toMatchObject({ version: 3, instructions: 'Read first' });
    expect((await restore()).statusCode).toBe(409);
    expect(
      (await app.inject({ url: `${base}/skills/check/versions`, headers })).json(),
    ).toHaveLength(3);
  } finally {
    await app.close();
  }
});

it('only exposes the results of reviewed steps from the assigned experience', async () => {
  const f = await profileWith();
  const source = await turn(f, 1, 'probe');
  const review = await f.services.learning.schedule(f.profile.id, source.id);
  if (!review) throw new Error('Missing review');
  const step = () =>
    reviewCall(f, review, 'read_step', {
      sourceRunId: source.id,
      toolCallId: 'probe-1',
      offset: 0,
    });
  await expect(step()).rejects.toThrow();
  const item = `run:${source.id}`;
  await reviewCall(f, review, 'read_experience', { item, offset: 0 });
  expect(await step()).toMatchObject({ data: expect.any(String), nextOffset: null });
  await reviewCall(f, review, 'finish_review', { item, outcome: 'analyzed', appliedSkills: [] });
  await expect(step()).rejects.toThrow();
});

it('requires owner evidence for a learned skill and continues reviewing', async () => {
  const f = await profileWith(),
    p = f.profile.id,
    library = f.services.skillLibrary(p);
  const session = await f.services.sessions.createGatewaySession(p, {});
  const runtime = new AgentRuntime(f.services, () =>
    mockModel({ doGenerate: async () => answer('Done') }),
  );
  const source = await f.services.runs.submit(p, session.id, {
    text: 'Always check the date before drafting a report',
    requestKey: 'owner',
  });
  await runtime.execute(p, source.id);
  const review = await f.services.learning.schedule(p, source.id);
  if (!review) throw new Error('No owner review');
  const item = `run:${source.id}`;
  const write = () =>
    library.create(
      {
        name: 'report-date',
        description: 'Prepare reports',
        instructions: 'Check the date first.',
      },
      p,
      undefined,
      { review: review.id, source: source.id, topic: 'reports', reason: 'Owner correction' },
    );
  await expect(write()).rejects.toThrow();
  expect((await library.read()).skills).toHaveLength(0);
  await reviewCall(f, review, 'read_experience', { item, offset: 0 });
  await write();
  expect((await library.read()).skills).toMatchObject([{ name: 'report-date', version: 1 }]);
  await reviewCall(f, review, 'finish_review', { item, outcome: 'applied', appliedSkills: [] });
  await runtime.execute(p, review.id);
  const next = await turn(f, 0, 'another-review');
  expect((await f.services.learning.schedule(p, next.id))?.input).toContain(next.id);
});

it('reviews installed skills gradually without replaying conversations or archiving on its own', async () => {
  const f = await profileWith(),
    p = f.profile.id,
    library = f.services.skillLibrary(p),
    db = f.services.store.db;
  for (const name of ['alpha', 'beta', 'gamma', 'omega']) {
    await library.create(
      { name, description: 'Prepare a report', instructions: 'Check dates.' },
      p,
    );
  }
  const { readFile } = await import('node:fs/promises');
  const migration = await readFile(
    new URL('../migrations/0129_learning_skills.sql', import.meta.url),
    'utf8',
  );
  await db.execute(sql.raw(migration.split('--> statement-breakpoint').at(-1) as string));
  const review = await f.services.learning.schedule(p);
  if (!review) throw new Error('Missing library review');
  expect(review.input).toContain('skill:alpha');
  expect(review.input).not.toContain('skill:omega');
  expect(
    await rows(db, sql`select id from learning_experiences where profile_id=${p}`),
  ).toHaveLength(0);
  const item = 'skill:alpha';
  const page = (await reviewCall(f, review, 'read_experience', { item, offset: 0 })) as {
    data: string;
  };
  expect(JSON.parse(page.data)).toMatchObject({
    name: 'alpha',
    version: 1,
    instructions: 'Check dates.',
  });
  expect(
    await reviewCall(f, review, 'propose_archive', {
      name: 'alpha',
      version: 1,
      reason: 'Duplicate of beta',
    }),
  ).toHaveLength(1);
  await reviewCall(f, review, 'finish_review', {
    item,
    outcome: 'awaitingReview',
    appliedSkills: [],
  });
  expect(
    await reviewCall(f, review, 'finish_review', { item, outcome: 'discarded' }),
  ).toMatchObject({ status: 'already_finished', outcome: 'awaitingReview' });
  expect((await library.read(undefined, { name: 'alpha' })).skills[0]?.enabled).toBe(true);
  await library.update('beta', { instructions: 'Check dates twice.', expectedVersion: 1 });
  expect(
    await reviewCall(f, review, 'read_experience', { item: 'skill:beta', offset: 0 }),
  ).toMatchObject({ status: 'unavailable' });
});

it('keeps the original version pending owner review when a supplement loses facts', async () => {
  const f = await profileWith(),
    p = f.profile.id;
  f.session = await f.services.sessions.createGatewaySession(p, {});
  const original = await f.services.memories.remember(p, {
    key: 'report',
    content: 'Include a date and a delivery contact.',
    expectedVersion: 0,
  });
  const source = await turn(f, 0, 'weekly');
  const review = await f.services.learning.schedule(p, source.id);
  if (!review) throw new Error('Missing review');
  await reviewCall(f, review, 'read_experience', { item: `run:${source.id}`, offset: 0 });
  await f.services.memories.remember(
    p,
    {
      key: 'report',
      content: 'Include a date and a chart.',
      expectedVersion: original.version,
      change: 'supplement',
      sourceRunId: source.id,
    },
    review.sessionId,
    review.id,
  );
  expect(await reviewReport(f, review.id)).toMatchObject({ memoryConflicts: 1 });
  expect(await f.services.memories.get(p, 'report')).toMatchObject({
    content: original.content,
    version: original.version,
    disputed: true,
  });
});

async function reviewReport(f: Awaited<ReturnType<typeof profileWith>>, id: string) {
  const token = 'synthetic-review-report-test-token';
  const app = createApp({ ...f.services, token, logger: false });
  try {
    const response = await app.inject({
      url: `/v1/profiles/${f.profile.id}/learning/reviews`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    return response.json().find((entry: { id: string }) => entry.id === id);
  } finally {
    await app.close();
  }
}

it('retires a pending turn on the original report once an automatic retry finishes', async () => {
  const f = await profileWith(),
    p = f.profile.id;
  const source = await turn(f, 0, 'missed');
  const first = await f.services.learning.schedule(p, source.id);
  if (!first) throw new Error('Missing review');
  await new AgentRuntime(f.services, () =>
    mockModel({ doGenerate: async () => answer('Done') }),
  ).execute(p, first.id);
  expect(await reviewReport(f, first.id)).toMatchObject({
    pending: 1,
    memoryConflicts: 0,
    followUps: [{ kind: 'turn', name: 'Work', progress: 'unread', state: 'retry' }],
  });
  await f.services.store.db.execute(
    sql`update learning_experiences set available_at=now() where id=${source.id}`,
  );
  const retry = await f.services.learning.schedule(p);
  if (!retry) throw new Error('Missing retry');
  const item = `run:${source.id}`;
  await reviewCall(f, retry, 'read_experience', { item, offset: 0 });
  await reviewCall(f, retry, 'finish_review', { item, outcome: 'analyzed', appliedSkills: [] });
  expect(await reviewReport(f, first.id)).toMatchObject({
    pending: 0,
    followUps: [{ kind: 'turn', progress: 'unread', state: 'completed' }],
  });
});

it('skips an assigned conversation deleted between reading and acknowledgement', async () => {
  const f = await profileWith(),
    p = f.profile.id;
  f.session = await f.services.sessions.createGatewaySession(p, {});
  const source = await turn(f, 0, 'removed');
  const review = await f.services.learning.schedule(p, source.id);
  if (!review) throw new Error('Missing review');
  const item = `run:${source.id}`;
  await reviewCall(f, review, 'read_experience', { item, offset: 0 });
  await f.services.sessions.deleteSession(p, f.session.id);
  expect(
    await reviewCall(f, review, 'finish_review', { item, outcome: 'analyzed', appliedSkills: [] }),
  ).toMatchObject({ status: 'unavailable' });
  expect(await reviewCall(f, review, 'read_experience', { item, offset: 0 })).toMatchObject({
    status: 'unavailable',
  });
  expect(await reviewReport(f, review.id)).toMatchObject({ pending: 0, sources: [] });
});
