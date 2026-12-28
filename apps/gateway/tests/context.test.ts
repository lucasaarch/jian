import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Message } from '@jian/contracts';
import { type ModelMessage, tool } from 'ai';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { fitPrompt, promptTokens, tokenCounter, truncatePrompt } from '../src/context/budget.js';
import { buildContext } from '../src/context/build.js';
import {
  compactPrompt,
  needsCompaction,
  SEGMENT_TOKENS,
  SUMMARY_TOKENS,
} from '../src/context/compaction.js';
import { toolHistoryByRun } from '../src/context/tool-history.js';
import { insertMessage } from '../src/sessions/repository.js';
import { profileRevisions, profiles, runs } from '../src/storage/schema.js';
import { mockModel } from './helpers/model.js';
import { testServices } from './helpers/services.js';

async function fixture() {
  const services = await testServices();

  const profile = await services.profiles.createProfile({
    name: 'Atlas',
    identity: {
      role: 'Researcher',
      tone: 'Concise',
      goals: ['Find deployment facts'],
    },
    model: { provider: 'openai', modelId: 'gpt-4o', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
  });
  await services.skillLibrary(profile.id).create({
    name: 'lookup',
    description: 'Search the catalog',
    instructions: 'Private skill body',
  });

  const session = await services.sessions.createSession(profile.id, { title: 'Test' });

  const run = await services.runs.submit(profile.id, session.id, {
    text: 'When was the deployment?',
    requestKey: 'one',
  });

  return { services, profile, session, run };
}

describe('context', () => {
  it('loads current preference instructions independently of recall and isolates agents', async () => {
    const { services, profile, run } = await fixture();
    const other = await services.profiles.createProfile({ name: 'Robin' });
    const save = (id: string, content: string, expectedVersion = 0) =>
      services.memories.remember(id, {
        key: 'style',
        kind: 'preference',
        content,
        expectedVersion,
      });
    await save(profile.id, 'Write in short paragraphs.');
    await save(other.id, 'Prefer rhymes.');
    const first = await services.contexts.context(run, []);
    expect(first.system).toContain('Write in short paragraphs.');
    expect(first.system).not.toContain('Prefer rhymes.');
    await save(profile.id, 'Summarize each deployment.', 1);
    const second = await services.contexts.context(run, []);
    expect(second.system).not.toContain('Write in short paragraphs.');
    expect(second.system).toContain('Summarize each deployment.');
    expect(JSON.stringify(second.messages)).not.toContain('Summarize each deployment.');
  });

  it('uses the current app and keeps chat guidance out of non-chat tasks', async () => {
    const { services, profile, run } = await fixture();
    const session = await services.sessions.createGatewaySession(profile.id, {});
    const desktop = await services.runs.submit(
      profile.id,
      session.id,
      {
        text: 'Compare two plans.',
        requestKey: 'desktop',
      },
      { ownerMessage: true, client: 'desktop' },
    );
    const prompt = (await services.contexts.context(desktop, [])).system;
    expect(prompt).toContain('"Atlas", an AI agent running in Jian');
    expect(prompt).toContain('Jian desktop chat');
    expect(prompt).toContain('small comparisons');
    expect(prompt).not.toContain(profile.id);
    expect(prompt).not.toContain(session.id);
    const sources = { servers: [], history: [], activities: [], memories: [] };
    const mobile = buildContext(run, { ...sources, channel: 'gateway', client: 'mobile' }).system;
    expect(mobile).toContain('Jian mobile chat');
    expect(mobile).toContain('phone');
    for (const channel of ['whatsapp', 'telegram']) {
      const messaging = buildContext(run, { ...sources, channel }).system;
      expect(messaging.toLowerCase()).toContain(channel);
      expect(messaging).toContain('plain text');
      expect(messaging).toContain('instead of tables');
    }
    expect(buildContext(run, { ...sources, channel: 'email' }).system).not.toContain(
      'small comparisons',
    );
  });

  it('loads legacy identities without exposing retired boundaries to new or frozen runs', async () => {
    const { services, profile, run } = await fixture();
    const legacy = { ...profile.identity, boundaries: ['An old identity rule'] };

    await services.store.db
      .update(profiles)
      .set({ identity: legacy })
      .where(eq(profiles.id, profile.id));
    await services.store.db
      .update(profileRevisions)
      .set({ document: { ...profile, identity: legacy } })
      .where(eq(profileRevisions.profileId, profile.id));

    expect((await services.profiles.profile(profile.id)).identity).toEqual(profile.identity);
    expect((await services.profiles.revisions(profile.id))[0]?.profile.identity).toEqual(
      profile.identity,
    );
    expect((await services.runs.run(profile.id, run.id)).profile.identity).toEqual(
      profile.identity,
    );
  });

  it('removes retired profile fields from storage while preserving frozen runs', async () => {
    const { services, profile, run } = await fixture();
    const db = services.store.db;
    const summary = 'An old profile summary';
    const identity = { ...profile.identity, boundaries: ['An old identity rule'] };
    const document = { ...profile, summary, identity };
    const migration = await readFile(
      new URL('../migrations/0121_agent-profile-fields.sql', import.meta.url),
      'utf8',
    );

    await services.store.transaction(profile.id, async (tx) => {
      await tx.execute(sql`ALTER TABLE "profiles" ADD COLUMN "summary" text NOT NULL DEFAULT ''`);
      await tx.execute(sql`UPDATE "profiles" SET "summary" = ${summary},
        "identity" = ${JSON.stringify(identity)}::jsonb WHERE "id" = ${profile.id}`);
      await tx
        .update(profileRevisions)
        .set({ document })
        .where(eq(profileRevisions.profileId, profile.id));

      for (const statement of migration.split('--> statement-breakpoint')) {
        await tx.execute(sql.raw(statement));
      }
    });

    const [stored] = await db.select().from(profiles).where(eq(profiles.id, profile.id));
    expect(stored?.identity).toEqual(profile.identity);
    const [revision] = await db
      .select({ document: profileRevisions.document })
      .from(profileRevisions)
      .where(eq(profileRevisions.profileId, profile.id));
    expect(revision?.document).toEqual(profile);
    expect((await services.runs.run(profile.id, run.id)).profile).toEqual(profile);
    await expect(db.execute(sql`SELECT "summary" FROM "profiles"`)).rejects.toThrow();
  });

  it('removes the legacy compaction override from profiles, revisions and runs', async () => {
    const { services, profile, run } = await fixture();
    const db = services.store.db;
    const legacy = { ...profile.contextPolicy, compactAt: 400_000 };
    const migration = await readFile(
      new URL('../migrations/0122_model-compaction-threshold.sql', import.meta.url),
      'utf8',
    );

    await services.store.transaction(profile.id, async (tx) => {
      await tx.update(profiles).set({ contextPolicy: legacy }).where(eq(profiles.id, profile.id));
      await tx
        .update(profileRevisions)
        .set({ document: { ...profile, contextPolicy: legacy } })
        .where(eq(profileRevisions.profileId, profile.id));
      await tx.update(runs).set({ contextPolicy: legacy }).where(eq(runs.id, run.id));
      for (const statement of migration.split('--> statement-breakpoint')) {
        await tx.execute(sql.raw(statement));
      }
    });

    const [stored] = await db
      .select({ policy: profiles.contextPolicy })
      .from(profiles)
      .where(eq(profiles.id, profile.id));
    const [revision] = await db
      .select({ document: profileRevisions.document })
      .from(profileRevisions)
      .where(eq(profileRevisions.profileId, profile.id));
    const [storedRun] = await db
      .select({ policy: runs.contextPolicy })
      .from(runs)
      .where(eq(runs.id, run.id));
    expect(stored?.policy).toEqual(profile.contextPolicy);
    expect(revision?.document).toEqual(profile);
    expect(storedRun?.policy).toEqual(profile.contextPolicy);
    expect((await services.runs.run(profile.id, run.id)).contextPolicy).toEqual(
      profile.contextPolicy,
    );
  });

  it('replays tool inputs and results from the previous run without executing them', async () => {
    const { services, profile, session, run: first } = await fixture();
    const owner = randomUUID();
    expect(await services.lifecycle.claim(first.id, profile.id, owner)).not.toBeNull();
    await services.lifecycle.checkpoint(profile.id, first.id, owner, {
      phase: 'tool-started',
      toolName: 'lookup',
      toolCallId: 'call-1',
      input: { query: 'invoice-47' },
    });
    await services.lifecycle.checkpoint(profile.id, first.id, owner, {
      phase: 'step-completed',
      tools: [
        {
          toolName: 'lookup',
          toolCallId: 'call-1',
          result: { invoice: 'invoice-47', status: 'paid' },
        },
      ],
    });
    await services.lifecycle.finish(
      profile.id,
      first.id,
      owner,
      'completed',
      'The invoice was paid.',
    );
    const second = await services.runs.submit(profile.id, session.id, {
      text: 'What was the invoice number?',
      requestKey: 'two',
    });
    const context = await services.contexts.context(second, []);
    const evidence = context.messages.find((message) =>
      message.content.includes('Recorded tool activity'),
    );
    expect(evidence?.content).toContain('invoice-47');
    expect(evidence?.content).toContain('"status":"paid"');
    expect(context.messages.at(-1)?.content).toBe('What was the invoice number?');

    const priorAnswer = (await services.sessions.messages(profile.id, session.id)).find(
      (message) => message.runId === first.id && message.role === 'assistant',
    );
    expect(priorAnswer).toBeDefined();
    if (!priorAnswer) throw new Error('Previous answer missing');
    await services.sessions.summarize(
      profile.id,
      session.id,
      'The invoice lookup returned invoice-47, paid.',
      priorAnswer.createdAt,
      priorAnswer.id,
    );
    const compacted = await services.contexts.context(second, []);
    expect(compacted.system).toContain('invoice-47, paid');
    expect(
      compacted.messages.some((message) => message.content.includes('Recorded tool activity')),
    ).toBe(false);
  });

  it('uses the saved summary instead of replaying tool results it already covers', () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const rows = [
      {
        runId,
        createdAt: new Date('2026-09-29T10:00:00Z'),
        data: {
          phase: 'tool-started',
          toolName: 'search',
          toolCallId: 'old',
          input: { query: 'old' },
        },
      },
      {
        runId,
        createdAt: new Date('2026-09-29T10:00:01Z'),
        data: {
          phase: 'context-compacted',
          summary: 'Old search was completed.',
        },
      },
      {
        runId,
        createdAt: new Date('2026-09-29T10:00:02Z'),
        data: {
          phase: 'tool-uncertain',
          toolName: 'update',
          toolCallId: 'new',
          reason: 'Connection lost',
        },
      },
    ];
    const result = toolHistoryByRun(rows, 'Old search was completed.').get(runId) ?? '';
    expect(result).not.toContain('"old"');
    expect(result).toContain('"state":"uncertain"');
    expect(result).toContain('Connection lost');
    expect(toolHistoryByRun(rows, 'Another summary').get(runId)).toContain('"old"');
  });

  it('carries more than 40 group turns and resumes exactly after a checkpoint', async () => {
    const services = await testServices();
    const profile = await services.profiles.createProfile({
      name: 'Group reader',
      model: { provider: 'openai', modelId: 'gpt-4o', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
    });
    const session = await services.sessions.createSession(profile.id, { title: 'Group' });
    const stamp = '2026-09-29T10:00:00.000Z';
    const ids = Array.from(
      { length: 52 },
      (_, index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`,
    );
    for (const [index, id] of ids.entries()) {
      await insertMessage(services.store.db, {
        id,
        profileId: profile.id,
        sessionId: session.id,
        role: 'user',
        content: `Alice: group turn ${index}`,
        author: { id: 'alice', name: 'Alice' },
        createdAt: stamp,
      });
    }
    const first = await services.runs.submit(profile.id, session.id, {
      text: 'What did Alice say?',
      requestKey: 'group-first',
    });
    const full = await services.contexts.context(first, []);
    expect(full.messages[0]?.content).toContain('group turn 0');
    expect(full.messages[0]?.content).toContain('group turn 51');
    expect(full.messages.at(-1)?.content).toContain('What did Alice say?');

    await services.sessions.summarize(profile.id, session.id, 'Legacy checkpoint', stamp);
    // Timestamp-only checkpoints (pre message-id cursor) must not reload the covered turns.
    const legacy = await services.contexts.context(first, []);
    expect(legacy.system).toContain('Legacy checkpoint');
    expect(legacy.messages[0]?.content).not.toContain('group turn 0');
    expect(legacy.messages.at(-1)?.content).toContain('What did Alice say?');

    await services.sessions.summarize(
      profile.id,
      session.id,
      'Alice discussed the group.',
      stamp,
      ids[49],
    );
    const resumed = await services.contexts.context(first, []);
    expect(resumed.system).toContain('Alice discussed the group.');
    expect(resumed.messages[0]?.content).not.toContain('group turn 49');
    expect(resumed.messages[0]?.content).toContain('group turn 50');
    expect(resumed.messages[0]?.content).toContain('group turn 51');
    expect(resumed.messages.at(-1)?.content).toContain('What did Alice say?');
  });

  it('retains a Unicode current turn when the old history setting is zero', async () => {
    const services = await testServices();

    const profile = await services.profiles.createProfile({
      name: 'Zero history',
      model: { provider: 'openai', modelId: 'gpt-4o', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
      contextPolicy: { historyTokens: 0 },
    });

    const session = await services.sessions.createSession(profile.id, { title: 'Unicode' });

    const run = await services.runs.submit(profile.id, session.id, {
      text: 'Café 世界 🌍',
      requestKey: 'current',
    });

    const context = await services.contexts.context(run, []);

    expect(context.messages.at(-1)).toEqual({ role: 'user', content: 'Café 世界 🌍' });
    expect(context.messages.at(-2)?.content).toMatch(/^Turn context/);
  });

  it('includes structured identity and a skill catalog while selecting relevant memories', async () => {
    const { services, profile, run } = await fixture();

    await services.memories.remember(profile.id, {
      key: 'deployment',
      content: 'Deployment completed at 21:00',
      expectedVersion: 0,
    });

    await services.memories.remember(profile.id, {
      key: 'weather',
      content: 'Forecast is sunny',
      expectedVersion: 0,
    });

    const context = buildContext(run, {
      servers: [],
      library: await services.skillLibrary(profile.id).read(),
      memories: await services.memories.memories(profile.id),
      activities: [],
      history: await services.sessions.messages(profile.id, run.sessionId),
    });

    const turn = context.messages.at(-2)?.content;

    expect(context.system).toContain('Researcher');
    expect(context.system).toContain('Find deployment facts');
    expect(context.system).toContain('lookup');
    expect(context.system).not.toContain('Search the catalog');
    expect(context.system).not.toContain('Private skill body');
    // What the turn recalls changes from turn to turn: it is said with the turn, not the
    // instructions a provider caches.
    expect(context.system).not.toContain('Deployment completed at 21:00');
    expect(turn).toContain('Deployment completed at 21:00');
    expect(turn).not.toContain('Forecast is sunny');
    expect(context.messages.at(-1)?.content).toBe('When was the deployment?');
  });

  it('previews the matching passage of a long body-only recall and keeps the full note accessible', async () => {
    const { services, profile, run } = await fixture();
    const content = `${'Unrelated notes. '.repeat(100)}Deployment completed at 21:00.`;
    await services.memories.remember(profile.id, { key: 'logbook', content, expectedVersion: 0 });
    const memories = await services.memories.memories(profile.id);
    const turn = buildContext(run, {
      servers: [],
      memories,
      activities: [],
      history: [],
    }).messages.at(-2)?.content;
    expect(turn).toContain('Deployment completed at 21:00.');
    expect(turn).toContain('read_memories');
    expect(turn).not.toContain(content);
    expect(await services.memories.readForRun(run, '', undefined, 'logbook')).toMatchObject([
      { content },
    ]);
  });

  it('counts the tools the turn sends in the Context line', async () => {
    const { run } = await fixture();
    const line = (toolTokens?: number) => {
      const turn = buildContext(run, {
        servers: [],
        memories: [],
        activities: [],
        history: [],
        scale: 1,
        ...(toolTokens ? { toolTokens } : {}),
      }).messages.at(-2)?.content;
      return Number(/starts at about ([\d,]+) tokens/.exec(turn ?? '')?.[1]?.replaceAll(',', ''));
    };

    // The runtime compacts by a size that includes the tool definitions; the line did not.
    expect(line(9_000) - line()).toBe(9_000);
  });

  it('recalls memories up to their budget in Claude tokens, not bytes', async () => {
    const services = await testServices();
    const profile = await services.profiles.createProfile({
      name: 'Atlas',
      model: { provider: 'anthropic', modelId: 'claude-opus-5-5', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
      contextPolicy: { memoryTokens: 8000 },
    });
    const session = await services.sessions.createSession(profile.id, { title: 'Recall' });
    const run = await services.runs.submit(profile.id, session.id, {
      text: 'When was the deployment?',
      requestKey: 'recall',
    });
    const remember = async (count: number) => {
      for (let index = 0; index < count; index++) {
        await services.memories.remember(profile.id, {
          key: `deployment-${count}-${index}`,
          content: `Deployment note ${index}: ${'the release went out on time. '.repeat(70)}`,
          expectedVersion: 0,
        });
      }
    };
    const recalled = async () => {
      const turn = buildContext(run, {
        servers: [],
        memories: await services.memories.memories(profile.id),
        activities: [],
        history: [],
      }).messages.at(-2)?.content;
      return (turn?.match(/"key":"deployment-/g) ?? []).length;
    };

    // Six of about 2 KB: some 6,000 of Claude's tokens at the half a token it starts from, all
    // within 8,000. Counted a byte a token, as before, three came back.
    await remember(6);
    expect(await recalled()).toBe(6);
    // Twenty-four are well past it: only what the budget holds is recalled.
    await remember(18);
    expect(await recalled()).toBeLessThan(10);
  });

  it('says how far the turn starts from where Jian compacts, not from the whole window', async () => {
    const services = await testServices();
    const profile = await services.profiles.createProfile({
      name: 'Atlas',
      model: { provider: 'anthropic', modelId: 'claude-opus-5-5', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
      contextPolicy: { inputTokens: 1_000_000, outputTokens: 64_000 },
    });
    const session = await services.sessions.createSession(profile.id, { title: 'Line' });
    const run = await services.runs.submit(profile.id, session.id, {
      text: 'Hello',
      requestKey: 'line',
    });

    const turn = buildContext(run, {
      servers: [],
      memories: [],
      activities: [],
      history: [],
      scale: 0.5,
    }).messages.at(-2)?.content;

    // On a 1M window with a 64k reserve Jian compacts at 773,217 by default.
    const line =
      /Context: this turn starts at about ([\d,]+) tokens, (\d+)% of the way to 773,217, where Jian summarises the older turns\./.exec(
        turn ?? '',
      );
    expect(line).not.toBeNull();
    const used = Number(line?.[1]?.replaceAll(',', ''));
    expect(Number(line?.[2])).toBe(Math.round((used / 773_217) * 100));
  });

  it('refuses an oversized prompt instead of silently dropping tool-call/result blocks', () => {
    const messages = [
      { role: 'user' as const, content: 'old'.repeat(5000) },
      { role: 'assistant' as const, content: 'old answer'.repeat(3000) },
      { role: 'user' as const, content: 'current question' },
      {
        role: 'assistant' as const,
        content: [
          { type: 'tool-call' as const, toolCallId: 'latest', toolName: 'search', input: {} },
        ],
      },
      {
        role: 'tool' as const,
        content: [
          {
            type: 'tool-result' as const,
            toolCallId: 'latest',
            toolName: 'search',
            output: { type: 'text' as const, value: 'answer' },
          },
        ],
      },
    ];

    expect(() =>
      fitPrompt({
        provider: 'anthropic',
        modelId: 'test',
        policy: { inputTokens: 4096, outputTokens: 256 },
        instructions: 'Answer carefully.',
        messages,
        tools: {},
      }),
    ).toThrow('Context budget exceeded');

    const truncated = truncatePrompt({
      provider: 'anthropic',
      modelId: 'test',
      policy: { inputTokens: 4096, outputTokens: 256 },
      instructions: 'Answer carefully.',
      messages,
      tools: {},
      currentStartIndex: 2,
    });
    expect(truncated).toBeDefined();
    expect(truncated?.droppedBlocks).toBeGreaterThan(0);
    expect(JSON.stringify(truncated?.messages)).toContain('current question');
    expect(JSON.stringify(truncated?.messages)).not.toContain('old'.repeat(20));
  });

  it('sheds the oldest tool results of a current turn that outgrew the window alone', () => {
    const step = (id: string, value: string): ModelMessage[] => [
      {
        role: 'assistant',
        content: [{ type: 'tool-call', toolCallId: id, toolName: 'search', input: {} }],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: id,
            toolName: 'search',
            output: { type: 'text', value },
          },
        ],
      },
    ];
    const messages: ModelMessage[] = [
      { role: 'user', content: 'current question' },
      ...step('first', 'a'.repeat(2500)),
      ...step('second', 'b'.repeat(2500)),
      ...step('latest', 'answer'),
    ];

    const truncated = truncatePrompt({
      provider: 'anthropic',
      modelId: 'test',
      policy: { inputTokens: 4096, outputTokens: 256 },
      instructions: 'Answer carefully.',
      messages,
      tools: {},
      currentStartIndex: 0,
    });

    const text = JSON.stringify(truncated?.messages);
    expect(truncated?.shedResults).toBe(1);
    expect(text).toContain('current question');
    expect(text).toContain('read_artifact with toolCallId \\"first\\"');
    expect(text).not.toContain('a'.repeat(100));
    expect(text).toContain('b'.repeat(100));
    expect(text).toContain('answer');
    expect(truncated?.messages).toHaveLength(messages.length);
  });

  it('never sheds the latest step of the current turn', () => {
    expect(
      truncatePrompt({
        provider: 'anthropic',
        modelId: 'test',
        policy: { inputTokens: 4096, outputTokens: 256 },
        instructions: 'Answer carefully.',
        messages: [
          { role: 'user', content: 'current question' },
          {
            role: 'assistant',
            content: [{ type: 'tool-call', toolCallId: 'only', toolName: 'search', input: {} }],
          },
          {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolCallId: 'only',
                toolName: 'search',
                output: { type: 'text', value: 'x'.repeat(5000) },
              },
            ],
          },
        ],
        tools: {},
        currentStartIndex: 0,
      }),
    ).toBeUndefined();
  });

  it('charges an image inside a tool result as pixels, not its base64', () => {
    const data = 'A'.repeat(800_000);
    const tokens = promptTokens({
      provider: 'anthropic',
      modelId: 'test',
      instructions: 'Answer.',
      tools: {},
      messages: [
        { role: 'user', content: 'Check the render' },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'look',
              toolName: 'analyze_media',
              output: {
                type: 'content',
                value: [
                  { type: 'text', text: 'Attached below' },
                  { type: 'image-data', data, mediaType: 'image/png' },
                  { type: 'file-data', data, mediaType: 'application/pdf' },
                ],
              },
            },
          ],
        },
      ],
    });

    expect(tokens).toBeGreaterThan(8192);
    expect(tokens).toBeGreaterThan(16_384);
    expect(tokens).toBeLessThan(18_000);
  });

  it('fails if the mandatory current turn and tool schemas cannot fit with output reserved', () => {
    expect(() =>
      fitPrompt({
        provider: 'anthropic',
        modelId: 'test',
        policy: { inputTokens: 4096, outputTokens: 256 },
        instructions: 'x'.repeat(5000),
        messages: [{ role: 'user', content: 'current' }],
        tools: {},
      }),
    ).toThrow('Context budget exceeded');
  });

  it('charges exposed tool descriptions and schemas against the input budget', () => {
    const tools = {
      oversized: tool({
        description: 'x'.repeat(5000),
        inputSchema: z.object({ query: z.string() }),
      }),
    };

    expect(() =>
      fitPrompt({
        provider: 'anthropic',
        modelId: 'test',
        policy: { inputTokens: 4096, outputTokens: 256 },
        instructions: 'Answer.',
        messages: [{ role: 'user', content: 'Find this' }],
        tools,
      }),
    ).toThrow('Context budget exceeded');
  });
});

it('counts special-token literals as ordinary input', () => {
  const first = tokenCounter('openai', 'gpt-4o');

  expect(first('Explain <|endoftext|> literally.')).toBeGreaterThan(0);
});

describe('compaction', () => {
  const message = (id: string, content: string, at: string): Message => ({
    id,
    profileId: '11111111-1111-4111-8111-111111111111',
    sessionId: '33333333-3333-4333-8333-333333333333',
    runId: '22222222-2222-4222-8222-222222222222',
    role: 'user',
    content,
    createdAt: at,
  });

  it('replaces the older turns and keeps the recent ones as written', async () => {
    const history = Array.from({ length: 12 }, (_, index) =>
      message(
        `m${index}`,
        `turn ${index}: ${'details '.repeat(100)}`,
        new Date(1700000000000 + index * 1000).toISOString(),
      ),
    );

    let asked = '';

    const compacted = await compactPrompt({
      provider: 'openai',
      modelId: 'test',
      policy: { inputTokens: 16000, outputTokens: 512 },
      onUsage: async () => {},
      model: mockModel({
        doGenerate: async (options) => {
          asked = JSON.stringify(options.prompt);

          return {
            content: [{ type: 'text', text: '## Open request\nNone' }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, text: 5, reasoning: 0 },
            },
            warnings: [],
          };
        },
      }),
      previous: undefined,
      messages: history.map(({ role, content }) => ({ role, content })),
      signal: AbortSignal.timeout(5000),
    });

    expect(compacted?.messages.at(-1)?.content).toBe(history[11]?.content);
    expect(asked).toContain('turn 9');
    expect(asked).not.toContain('turn 10');
  });

  it('summarizes all history through a compactor with a smaller context', async () => {
    const messages = Array.from({ length: 14 }, (_, index) => ({
      role: 'user' as const,
      content: `turn-${index}: ${'details '.repeat(200)}`,
    }));
    let consumed = '';
    const result = await compactPrompt({
      provider: 'test',
      modelId: 'small',
      policy: { inputTokens: 5000, outputTokens: 512 },
      messages,
      signal: AbortSignal.timeout(5000),
      onUsage: async () => {},
      model: mockModel({
        doGenerate: async (options) => {
          const user = options.prompt.filter((message) => message.role === 'user');
          consumed += user
            .map((message) =>
              message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
            )
            .join('');
          return {
            content: [{ type: 'text', text: 'Checkpoint with decisions.' }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, text: 5, reasoning: 0 },
            },
            warnings: [],
          };
        },
      }),
    });
    expect(consumed).toBe(JSON.stringify(messages.slice(0, -2)));
    expect(result?.messages.at(-1)).toEqual(messages.at(-1));
    expect(result?.summary).toBe('Checkpoint with decisions.');
  });

  it('reads a long transcript in bounded segments, with room to write the record', async () => {
    const messages = Array.from({ length: 40 }, (_, index) => ({
      role: 'user' as const,
      content: `turn-${index}: ${'details '.repeat(4000)}`,
    }));
    const count = tokenCounter('test', 'large');
    const calls: Array<{ read: number; allowed?: number }> = [];
    await compactPrompt({
      provider: 'test',
      modelId: 'large',
      policy: { inputTokens: 1_000_000, outputTokens: 64_000 },
      messages,
      signal: AbortSignal.timeout(20000),
      onUsage: async () => {},
      model: mockModel({
        doGenerate: async (options) => {
          calls.push({
            read: count(JSON.stringify(options.prompt)),
            allowed: options.maxOutputTokens,
          });
          return {
            content: [{ type: 'text', text: 'Checkpoint.' }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, text: 5, reasoning: 0 },
            },
            warnings: [],
          };
        },
      }),
    });
    // One uncached call over the whole window is what a failure used to cost, every step.
    expect(calls.length).toBeGreaterThan(1);
    for (const call of calls) {
      expect(call.read).toBeLessThanOrEqual(SEGMENT_TOKENS + 1000);
      expect(call.allowed).toBe(SUMMARY_TOKENS);
    }
  });

  it('gives a segment room to rewrite a record longer than the usual summary', async () => {
    const asked: Array<number | undefined> = [];
    const summarise = (previous: string | undefined) =>
      compactPrompt({
        provider: 'test',
        modelId: 'large',
        policy: { inputTokens: 1_000_000, outputTokens: 64_000 },
        messages: Array.from({ length: 6 }, (_, index) => ({
          role: 'user' as const,
          content: `turn-${index}: ${'details '.repeat(2000)}`,
        })),
        previous,
        signal: AbortSignal.timeout(20000),
        onUsage: async () => {},
        model: mockModel({
          doGenerate: async (options) => {
            asked.push(options.maxOutputTokens);
            return {
              content: [{ type: 'text', text: 'Checkpoint.' }],
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 5, text: 5, reasoning: 0 },
              },
              warnings: [],
            };
          },
        }),
      });

    // A record of 12,000 tokens, as one written in place on a large window can be: folding the
    // turns into it at the usual 8,192 cut it off, and compaction failed twice for good.
    await summarise('r'.repeat(12_000));
    expect(asked.at(-1)).toBe(15_000);
    await summarise('r'.repeat(40_000));
    expect(asked.at(-1)).toBe(32_000);
    await summarise('r'.repeat(1_000));
    expect(asked.at(-1)).toBe(SUMMARY_TOKENS);
  });

  it('leaves a short conversation alone', async () => {
    const history = Array.from({ length: 3 }, (_, index) =>
      message(
        `m${index}`,
        `turn ${index}: ${'details '.repeat(100)}`,
        new Date(1700000000000 + index * 1000).toISOString(),
      ),
    );

    await expect(
      compactPrompt({
        provider: 'openai',
        modelId: 'test',
        policy: { inputTokens: 16000, outputTokens: 512 },
        onUsage: async () => {},
        model: mockModel({ doGenerate: async () => ({}) as never }),
        previous: undefined,
        messages: history.map(({ role, content }) => ({ role, content })),
        signal: AbortSignal.timeout(5000),
      }),
    ).resolves.toBeUndefined();
  });

  it('compacts only once the prompt is nearly full', () => {
    expect(needsCompaction(8300, 10000)).toBe(true);
    expect(needsCompaction(8200, 10000)).toBe(false);
  });
});

it('reserves pixel tokens for image files without counting their base64 transport', () => {
  const cost = (data: string) =>
    promptTokens({
      provider: 'anthropic',
      modelId: 'test',
      instructions: '',
      tools: {},
      messages: [{ role: 'user', content: [{ type: 'file', mediaType: 'image/png', data }] }],
    });
  expect(cost('AA==')).toBeGreaterThan(8192);
  expect(cost('AA==')).toBe(cost('AA=='.repeat(10000)));
});

it('retires old observation batches, preserving the latest results and their call pairs', async () => {
  const { workingSet } = await import('../src/context/budget.js');
  const reduce = workingSet(1000000, false);
  const messages: import('ai').ModelMessage[] = [];
  for (let index = 0; index < 10; index++) {
    const call = { toolCallId: `read-${index}`, toolName: 'read_file' };
    messages.push(
      { role: 'assistant', content: [{ type: 'tool-call', ...call, input: {} }] },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            ...call,
            output: { type: 'text', value: `sample-${index}${'x'.repeat(12000)}` },
          },
        ],
      },
    );
  }
  const reduced = reduce(messages, 1, (text) => text.length);
  expect(JSON.stringify(reduced)).toContain('read_artifact');
  expect(JSON.stringify(reduced)).not.toContain('sample-0');
  expect(JSON.stringify(reduced)).toContain('sample-9');
  expect(reduced).toHaveLength(messages.length);
  expect(JSON.stringify(reduce(messages, 1, (text) => text.length))).toBe(JSON.stringify(reduced));
});
