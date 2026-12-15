import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { asValue } from 'awilix';
import { desc, eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { LocalImportSourceReader } from '../../../src/core/imports/local-imports.js';
import {
  LlmConversationBusyError,
  type LlmConversationRepository,
  LlmRunResumeConflictError,
} from '../../../src/core/llm/conversation-ports.js';
import type { ProviderModelGateway } from '../../../src/core/llm/ports.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import { PostgresLlmConversationRepository } from '../../../src/platform/database/postgres-llm-conversation-repository.js';
import type { PostgresLocalImportStore } from '../../../src/platform/database/postgres-local-import-store.js';
import {
  gatewaySecrets,
  mcpServers,
  runs,
  sessions,
} from '../../../src/platform/database/schema.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

function signal() {
  let notify!: () => void;
  const ready = new Promise<void>((resolve) => {
    notify = resolve;
  });
  return { ready, notify };
}

// A stream can send headers before the provider sees the request. Wait for the
// provider, but fail if the stream ends or reaches its own deadline first.
async function waitForProvider(response: Response, ready: Promise<void>) {
  expect(response.status).toBe(200);
  const body = response.text().catch((error: unknown) => error);
  await expect(Promise.race([ready, body])).resolves.toBeUndefined();
  return { body };
}

export async function expectLlmRuntime(database: PostgresDatabase, config: JianGatewayConfig) {
  let receivedToolOutput: string | undefined;
  let receivedAuthorization: string | undefined;
  let receivedEffort: string | undefined;
  let receivedAttachment = false;
  const upstreamOpened = signal();
  let upstreamClosed = false;
  let upstreamRequests = 0;
  let resumeToolSelections = 0;
  let resumeInferences = 0;
  const toolResultReceived = signal();
  let summaryRequests = 0;
  const checkpointPrompts: string[] = [];
  const titlePrompts: string[] = [];
  const initialTitle = signal();
  const provider = createServer(async (request, reply) => {
    receivedAuthorization = request.headers.authorization;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      messages: { role: string; content: string }[];
      model: string;
      reasoning_effort?: string;
    };
    if (body.messages[0]?.content.startsWith('Write a short title for a conversation')) {
      const prompt = body.messages.at(-1)?.content ?? '';
      titlePrompts.push(prompt);
      if (prompt === 'Count a🙂.') await initialTitle.ready;
      reply.setHeader('content-type', 'text/event-stream');
      reply.end(
        `data: ${JSON.stringify({
          id: 'title-response',
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta: { content: 'Counting characters' }, finish_reason: 'stop' }],
        })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    upstreamRequests += 1;
    if (body.model === 'test-resume') {
      const result = body.messages.find(({ role }) => role === 'tool');
      reply.setHeader('content-type', 'text/event-stream');
      if (result) {
        resumeInferences += 1;
        if (resumeInferences === 1) {
          reply.flushHeaders();
          toolResultReceived.notify();
          return;
        }
      } else {
        resumeToolSelections += 1;
      }
      const delta = result
        ? { content: `Recovered ${JSON.parse(result.content).characters} characters.` }
        : {
            tool_calls: [
              {
                index: 0,
                id: 'durable-count',
                type: 'function',
                function: { name: 'text_length', arguments: '{"text":"Ada"}' },
              },
            ],
          };
      reply.end(
        `data: ${JSON.stringify({
          id: 'resume-fixture',
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta, finish_reason: result ? 'stop' : 'tool_calls' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    if (body.model === 'test-checkpoint') {
      const documents = JSON.stringify(body.messages);
      const summarizing = body.messages.some(
        ({ role, content }) =>
          role === 'system' && content.startsWith('Write a concise conversation checkpoint.'),
      );
      if (summarizing) summaryRequests += 1;
      else checkpointPrompts.push(documents);
      reply.setHeader('content-type', 'text/event-stream');
      reply.end(
        `data: ${JSON.stringify({
          id: 'checkpoint-response',
          created: 1,
          model: body.model,
          choices: [
            {
              index: 0,
              delta: {
                content: summarizing ? 'Blue cover. One copy.' : 'The plan is ready.',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    receivedEffort = body.reasoning_effort;
    receivedAttachment ||= body.messages.some(
      ({ role, content }) =>
        role === 'user' && JSON.stringify(content).includes('Attachment notes'),
    );
    if (body.messages.at(-1)?.content === 'Wait for the client to disconnect.') {
      reply.once('close', () => {
        upstreamClosed = true;
      });
      reply.setHeader('content-type', 'text/event-stream');
      reply.flushHeaders();
      upstreamOpened.notify();
      return;
    }
    if (body.messages.at(-1)?.content === 'Send a large streaming response.') {
      reply.setHeader('content-type', 'text/event-stream');
      for (let index = 0; index < 24; index += 1) {
        reply.write(
          `data: ${JSON.stringify({
            id: 'large-response',
            created: 1,
            model: 'test-model',
            choices: [{ index: 0, delta: { content: 'x'.repeat(20_000) }, finish_reason: null }],
          })}\n\n`,
        );
      }
      reply.end(
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      );
      return;
    }
    const result = body.messages.find(({ role }) => role === 'tool');
    if (result) receivedToolOutput = result.content;
    const delta = result
      ? { content: 'There are 2 characters.' }
      : {
          tool_calls: [
            {
              index: 0,
              id: 'call_count',
              type: 'function',
              function: { name: 'text_length', arguments: '{"text":"a🙂"}' },
            },
          ],
        };
    reply.setHeader('content-type', 'text/event-stream');
    reply.end(
      `data: ${JSON.stringify({
        id: 'response-id',
        created: 1,
        model: 'test-model',
        choices: [{ index: 0, delta, finish_reason: result ? 'stop' : 'tool_calls' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      })}\n\ndata: [DONE]\n\n`,
    );
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address.');

  const container = createJianContainer(config);
  container.register('database', asValue(database));
  container.register(
    'localImportSourceReader',
    asValue<LocalImportSourceReader>({
      async read(source) {
        return source === 'codex'
          ? [
              {
                id: 'fixture:mcp',
                kind: 'mcp',
                name: 'notes',
                connection: {
                  name: 'notes',
                  url: 'https://notes.example/mcp',
                  bearerToken: 'fixture-private-token',
                },
              },
              {
                id: 'fixture:stdio',
                kind: 'mcp',
                name: 'local-notes',
                connection: {
                  name: 'local-notes',
                  command: 'example-mcp',
                  args: ['fixture-private-argument'],
                  env: { EXAMPLE_KEY: 'fixture-private-env' },
                },
              },
              {
                id: 'fixture:skill',
                kind: 'skill',
                name: 'weekly-report',
                skill: {
                  name: 'weekly-report',
                  description: 'Draft a weekly report',
                  instructions: 'Summarize the week.',
                },
              },
            ]
          : [];
      },
    }),
  );
  const gateway = container.resolve<ProviderModelGateway>('providerModelGateway');
  container.register(
    'providerModelGateway',
    asValue<ProviderModelGateway>({
      listModels: gateway.listModels.bind(gateway),
      complete: gateway.complete.bind(gateway),
      stream: gateway.stream.bind(gateway),
      knownModelLimits: (_kind, model) =>
        model === 'test-limited'
          ? { contextWindow: 256 }
          : model === 'test-checkpoint'
            ? { contextWindow: 480 }
            : undefined,
    }),
  );
  const http = container.resolve<JianHttpServer>('httpServer');
  const url = `http://127.0.0.1:${config.PORT}/v1`;
  const post = (path: string, body: unknown) =>
    fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
  try {
    await http.start();
    const connected = await post('/providers', {
      provider: 'openai-compatible',
      mode: 'api',
      label: 'Runtime test',
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      credential: 'synthetic-key',
    });
    expect(connected.status).toBe(201);
    const account = (await connected.json()) as { id: string; label: string };
    const reconnected = await post(`/providers/${account.id}/reconnect`, {
      credential: 'replacement-key',
    });
    expect(reconnected.status).toBe(200);
    expect(await reconnected.json()).toMatchObject({ id: account.id, label: account.label });
    const created = await post('/agents', { name: 'Runtime Test' });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const path = `/llm/agents/${id}/conversations`;
    const command = {
      provider: 'openai-compatible',
      modelId: 'test-model',
      reasoningEffort: 'high',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Count a🙂.' },
            {
              type: 'file',
              mediaType: 'text/plain',
              filename: 'notes.txt',
              data: Buffer.from('Attachment notes').toString('base64'),
            },
          ],
        },
      ],
      runtimeTools: ['text_length'],
    };
    const sources = {
      kind: 'repositories',
      repositories: ['studio/field-notes', 'studio/handbook'],
    };
    const response = await post(`${path}/stream`, { ...command, sources });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const events = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)));
    expect(events.map(({ type }) => type)).toEqual([
      'conversation',
      'tool-call',
      'tool-result',
      'text-delta',
      'usage',
      'finish',
    ]);
    expect(JSON.parse(receivedToolOutput ?? 'null')).toEqual({ characters: 2 });
    expect(receivedAuthorization).toBe('Bearer replacement-key');
    expect(receivedEffort).toBe('high');
    expect(receivedAttachment).toBe(true);
    expect(events.at(-2)?.usage).toMatchObject({
      inputTokens: 20,
      outputTokens: 10,
      contextInputTokens: 10,
    });
    expect(events.at(-2)?.usage).not.toHaveProperty('inferenceCalls');
    expect(events.at(-2)?.usage).not.toHaveProperty('cacheWriteInputTokens');
    const conversationId = events[0]?.conversationId;
    const listThreads = async () => {
      const response = await fetch(url + path);
      return (await response.json()) as {
        id: string;
        title: string;
        status: string;
        lastCompletedAt?: string;
      }[];
    };
    const threadTitle = async () =>
      (await listThreads()).find((thread) => thread.id === conversationId)?.title;
    expect(await threadTitle()).toBe('New thread');
    expect((await listThreads()).find((thread) => thread.id === conversationId)).toMatchObject({
      sources,
    });
    expect((await post(`${path}/stream`, { ...command, conversationId, sources })).status).toBe(
      400,
    );
    initialTitle.notify();
    await expect.poll(threadTitle).toBe('Counting characters');
    expect(titlePrompts).toEqual(['Count a🙂.']);
    const history = await fetch(`${url}${path}/${conversationId}`);
    const rows = (await history.json()) as { id: string; role: string; content: unknown }[];
    expect(rows.map(({ role }) => role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(rows[0]?.content).toEqual(command.messages[0]?.content);
    const older = await fetch(`${url}${path}/${conversationId}?before=${rows.at(-1)?.id}`);
    expect(await older.json()).toHaveLength(3);
    const firstCompletion = (await listThreads())[0]?.lastCompletedAt;
    expect(firstCompletion).toEqual(expect.any(String));
    const repository = container.resolve<LlmConversationRepository>('conversationRepository');
    const newerThread = await repository.startTurn({
      tenantId: 'local',
      agentId: id,
      provider: 'openai-compatible',
      modelId: 'test-model',
      messages: [{ role: 'user', content: 'Review the outline.' }],
      historyBudget: { bytes: 100_000, messages: 190 },
    });
    if (!newerThread) throw new Error('Expected the newer conversation.');
    expect((await listThreads())[0]).toMatchObject({
      id: newerThread.conversationId,
      status: 'running',
    });
    await database.db.update(runs).set({ status: 'waiting' }).where(eq(runs.id, newerThread.runId));
    expect((await listThreads())[0]).toMatchObject({
      id: newerThread.conversationId,
      status: 'pending',
    });
    const continued = await post(`${path}/stream`, {
      ...command,
      conversationId,
      messages: [{ role: 'user', content: 'Now count the next example.' }],
    });
    expect(continued.status).toBe(200);
    expect(await continued.text()).toContain('event: finish');
    const promoted = await listThreads();
    expect(promoted[0]).toMatchObject({ id: conversationId, status: 'done' });
    expect(Date.parse(promoted[0]?.lastCompletedAt ?? '')).toBeGreaterThan(
      Date.parse(firstCompletion ?? ''),
    );
    expect(promoted[1]).toMatchObject({ id: newerThread.conversationId, status: 'pending' });
    const renamed = await fetch(`${url}${path}/${conversationId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'My custom title' }),
    });
    expect(renamed.status).toBe(204);
    const suggested = await fetch(`${url}${path}/${conversationId}/title`, { method: 'POST' });
    expect(suggested.status).toBe(200);
    expect(await suggested.json()).toEqual({ title: 'Counting characters' });
    const wrongAgent = await fetch(
      `${url}/llm/agents/${randomUUID()}/conversations/${conversationId}/title`,
      { method: 'POST' },
    );
    expect(wrongAgent.status).toBe(404);
    expect(titlePrompts).toEqual(['Count a🙂.', 'Count a🙂.']);
    expect(await threadTitle()).toBe('My custom title');

    const beforeOversizedInput = upstreamRequests;
    const tooLarge = await post(`${path}/stream`, {
      ...command,
      modelId: 'test-limited',
      messages: [{ role: 'user', content: 'Oversized input. '.repeat(300) }],
    });
    expect(await tooLarge.text()).toContain(
      'The current input is too large for the selected model.',
    );
    expect(upstreamRequests).toBe(beforeOversizedInput);

    let checkpointThread: string | undefined;
    for (const text of [
      `Use a blue cover. ${'Old briefing. '.repeat(155)}`,
      `Print one copy. ${'Old notes. '.repeat(120)}`,
    ]) {
      const turn = await repository.startTurn({
        tenantId: 'local',
        agentId: id,
        conversationId: checkpointThread,
        provider: 'openai-compatible',
        modelId: 'test-checkpoint',
        messages: [{ role: 'user', content: text }],
        historyBudget: { bytes: 100_000, messages: 190 },
      });
      if (!turn) throw new Error('Expected the fixture conversation.');
      checkpointThread = turn.conversationId;
      await repository.completeTurn({
        tenantId: 'local',
        agentId: id,
        conversationId: turn.conversationId,
        runId: turn.runId,
        attemptId: turn.attemptId,
        generatedMessages: [{ role: 'assistant', content: 'Saved.' }],
        output: 'Saved.',
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          cachedInputTokens: 0,
          costUsd: null,
        },
      });
    }
    if (!checkpointThread) throw new Error('Expected a checkpoint thread.');
    const compacting = await post(`${path}/stream`, {
      provider: 'openai-compatible',
      modelId: 'test-checkpoint',
      conversationId: checkpointThread,
      maxOutputTokens: 64,
      messages: [{ role: 'user', content: 'Finish the job.' }],
    });
    expect(await compacting.text()).toContain('The plan is ready.');
    const [stored] = await database.db
      .select({ summary: sessions.summary, cursor: sessions.summarizedThroughId })
      .from(sessions)
      .where(eq(sessions.id, checkpointThread));
    expect(stored?.cursor).toEqual(expect.any(String));
    expect(JSON.parse(stored?.summary ?? 'null')).toMatchObject({
      version: 1,
      text: 'Blue cover. One copy.',
    });
    const compactedHistory = await fetch(`${url}${path}/${checkpointThread}`);
    expect(JSON.stringify(await compactedHistory.json())).toContain('Old briefing.');
    const afterCheckpoint = await post(`${path}/stream`, {
      provider: 'openai-compatible',
      modelId: 'test-checkpoint',
      conversationId: checkpointThread,
      maxOutputTokens: 64,
      messages: [{ role: 'user', content: 'What is the status?' }],
    });
    expect(await afterCheckpoint.text()).toContain('The plan is ready.');
    expect(summaryRequests).toBe(1);
    expect(checkpointPrompts).toHaveLength(2);
    for (const prompt of checkpointPrompts) {
      expect(prompt).toContain('Blue cover. One copy.');
      expect(prompt).not.toContain('Old briefing.');
    }

    const lateWriter = await repository.startTurn({
      tenantId: 'local',
      agentId: id,
      conversationId: checkpointThread,
      provider: 'openai-compatible',
      modelId: 'test-checkpoint',
      messages: [{ role: 'user', content: 'Old request' }],
      historyBudget: { bytes: 100_000, messages: 190 },
    });
    if (!lateWriter) throw new Error('Expected an active run.');
    await database.db
      .update(runs)
      .set({ leaseUntil: Date.now() - 1 })
      .where(eq(runs.id, lateWriter.runId));
    const nextWriter = await repository.startTurn({
      tenantId: 'local',
      agentId: id,
      conversationId: checkpointThread,
      provider: 'openai-compatible',
      modelId: 'test-checkpoint',
      messages: [{ role: 'user', content: 'New request' }],
      historyBudget: { bytes: 100_000, messages: 190 },
    });
    if (!nextWriter) throw new Error('Expected a replacement run.');
    await expect(
      repository.completeTurn({
        tenantId: 'local',
        agentId: id,
        conversationId: checkpointThread,
        runId: lateWriter.runId,
        attemptId: lateWriter.attemptId,
        generatedMessages: [{ role: 'assistant', content: 'Stale reply' }],
        output: 'Stale reply',
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          cachedInputTokens: 0,
          costUsd: null,
        },
      }),
    ).rejects.toThrow();
    const historyAfterLease = await fetch(`${url}${path}/${checkpointThread}`);
    expect(JSON.stringify(await historyAfterLease.json())).not.toContain('Stale reply');
    await repository.failTurn(
      'local',
      nextWriter.runId,
      nextWriter.attemptId,
      'Fixture cancelled.',
      'interrupted',
    );

    const requestId = randomUUID();
    const resumable = {
      provider: 'openai-compatible',
      modelId: 'test-resume',
      requestId,
      accountId: account.id,
      messages: [{ role: 'user', content: 'Count Ada.' }],
      runtimeTools: ['text_length'],
    };
    const abortResume = new AbortController();
    const firstAttempt = await fetch(`${url}${path}/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(resumable),
      signal: AbortSignal.any([abortResume.signal, AbortSignal.timeout(5_000)]),
    });
    const { body: firstAttemptBody } = await waitForProvider(
      firstAttempt,
      toolResultReceived.ready,
    );
    const duplicate = await post(`${path}/stream`, resumable);
    expect(duplicate.status).toBe(409);
    await duplicate.json();
    abortResume.abort();
    expect(await firstAttemptBody).toMatchObject({ name: 'AbortError' });
    const findResume = async () => {
      const [run] = await database.db
        .select({ status: runs.status, sessionId: runs.sessionId })
        .from(runs)
        .where(eq(runs.requestKey, requestId));
      return run;
    };
    await expect.poll(async () => (await findResume())?.status).toBe('interrupted');
    const mismatched = await post(`${path}/stream`, {
      ...resumable,
      messages: [{ role: 'user', content: 'A different request.' }],
    });
    expect(mismatched.status).toBe(409);
    await mismatched.json();
    const resumed = await post(`${path}/stream`, resumable);
    const resumedBody = await resumed.text();
    expect(resumed.status).toBe(200);
    expect(resumedBody).toContain('Recovered 3 characters.');
    expect(resumedBody).toContain('event: tool-call');
    expect(resumedBody).toContain('event: tool-result');
    expect(resumeToolSelections).toBe(1);
    const resumedConversation = await findResume();
    expect(resumedConversation?.status).toBe('completed');
    const resumedHistory = await fetch(`${url}${path}/${resumedConversation?.sessionId}`);
    const resumedRows = (await resumedHistory.json()) as { role: string }[];
    expect(resumedRows.map(({ role }) => role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    const completedRetry = await post(`${path}/stream`, resumable);
    expect(completedRetry.status).toBe(409);
    await completedRetry.json();

    const reattach = {
      tenantId: 'local',
      agentId: id,
      provider: 'openai-compatible',
      modelId: 'test-resume',
      messages: [{ role: 'user' as const, content: 'Recover after an expired lease.' }],
      historyBudget: { bytes: 100_000, messages: 190 },
      request: { id: randomUUID(), fingerprintInput: 'fixture request' },
    };
    const expired = await repository.startTurn(reattach);
    if (!expired) throw new Error('Expected the original attempt.');
    await database.db
      .update(runs)
      .set({ leaseUntil: Date.now() - 1 })
      .where(eq(runs.id, expired.runId));
    const recovered = await repository.startTurn(reattach);
    if (!recovered) throw new Error('Expected the recovered attempt.');
    expect(recovered.runId).toBe(expired.runId);
    expect(recovered.attemptId).not.toBe(expired.attemptId);
    await repository.failTurn('local', expired.runId, expired.attemptId, 'Stale error.');
    const [active] = await database.db
      .select({ status: runs.status })
      .from(runs)
      .where(eq(runs.id, recovered.runId));
    expect(active?.status).toBe('running');
    await repository.failTurn(
      'local',
      recovered.runId,
      recovered.attemptId,
      'Fixture cancelled.',
      'interrupted',
    );

    // A replacement owner may resume this exact turn before the database
    // lease expires. The previous process must lose write access immediately.
    let owner = randomUUID();
    const replica = (replicaId: string) =>
      new PostgresLlmConversationRepository({
        database,
        shards: { replicaId, owns: async (tenant) => tenant === 'local' && owner === replicaId },
      });
    const first = replica(owner);
    const replacementId = randomUUID();
    const replacement = replica(replacementId);
    const replay = { ...reattach, request: { ...reattach.request, id: randomUUID() } };
    const original = await first.startTurn(replay);
    if (!original) throw new Error('Expected a running turn.');
    const progress = {
      nextStep: 1,
      generated: [{ role: 'assistant' as const, content: 'Saved step.' }],
      usage: {
        inputTokens: 7,
        outputTokens: 3,
        totalTokens: 10,
        cachedInputTokens: 0,
        costUsd: null,
      },
      uncertainTools: [],
    };
    const write = {
      tenantId: 'local',
      runId: original.runId,
      attemptId: original.attemptId,
      progress,
    };
    await first.saveProgress(write);
    await expect(first.startTurn(replay)).rejects.toThrow(LlmConversationBusyError);
    await expect(replacement.startTurn(replay)).rejects.toThrow(LlmConversationBusyError);
    owner = replacementId;
    await expect(
      replacement.startTurn({
        ...replay,
        request: { ...replay.request, fingerprintInput: 'changed' },
      }),
    ).rejects.toThrow(LlmRunResumeConflictError);
    await expect(
      replacement.startTurn({
        ...replay,
        conversationId: original.conversationId,
        request: { ...replay.request, id: randomUUID() },
      }),
    ).rejects.toThrow(LlmConversationBusyError);
    const handedOff = await replacement.startTurn(replay);
    if (!handedOff) throw new Error('Expected the handoff to succeed.');
    expect(handedOff.runId).toBe(original.runId);
    expect(handedOff.previousProgress).toEqual(progress);
    await expect(first.saveProgress(write)).rejects.toThrow(LlmRunResumeConflictError);
    await first.failTurn('local', original.runId, original.attemptId, 'Stale error.');
    await replacement.saveProgress({ ...write, attemptId: handedOff.attemptId });
    await replacement.failTurn(
      'local',
      handedOff.runId,
      handedOff.attemptId,
      'Fixture cancelled.',
      'interrupted',
    );

    const large = await post(`/llm/agents/${id}/chat/stream`, {
      provider: command.provider,
      modelId: command.modelId,
      messages: [{ role: 'user', content: 'Send a large streaming response.' }],
    });
    const frames = await large.text();
    const deltas = frames
      .split('\n')
      .filter((line) => line.startsWith('data: {"type":"text-delta"'));
    expect(deltas).toHaveLength(24);
    expect(frames).toContain('event: finish');

    const abort = new AbortController();
    const interrupted = await fetch(`${url}${path}/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...command,
        conversationId,
        messages: [{ role: 'user', content: 'Wait for the client to disconnect.' }],
      }),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5_000)]),
    });
    const { body: interruptedBody } = await waitForProvider(interrupted, upstreamOpened.ready);
    const busy = await post(`${path}/stream`, { ...command, conversationId });
    expect(busy.status).toBe(409);
    await busy.json();
    abort.abort();
    expect(await interruptedBody).toMatchObject({ name: 'AbortError' });
    await expect
      .poll(async () => {
        const [last] = await database.db
          .select({ status: runs.status })
          .from(runs)
          .where(eq(runs.profileId, id))
          .orderBy(desc(runs.createdAt))
          .limit(1);
        return last?.status;
      })
      .toBe('interrupted');
    await expect.poll(() => upstreamClosed).toBe(true);
    const preview = await fetch(`${url}/local/imports/codex`);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toEqual([
      { id: 'fixture:mcp', kind: 'mcp', name: 'notes' },
      { id: 'fixture:stdio', kind: 'mcp', name: 'local-notes' },
      { id: 'fixture:skill', kind: 'skill', name: 'weekly-report' },
    ]);
    const imported = await post('/local/imports/codex', {
      ids: ['fixture:mcp', 'fixture:stdio', 'fixture:skill'],
    });
    expect(await imported.json()).toEqual({
      imported: ['fixture:mcp', 'fixture:stdio', 'fixture:skill'],
      skipped: [],
    });
    const repeated = await post('/local/imports/codex', { ids: ['fixture:mcp'] });
    expect(await repeated.json()).toEqual({ imported: [], skipped: ['fixture:mcp'] });
    const store = container.resolve<PostgresLocalImportStore>('localImportStore');
    expect(await store.listConnections('local')).toMatchObject([
      {
        name: 'local-notes',
        command: 'example-mcp',
        args: ['fixture-private-argument'],
        env: { EXAMPLE_KEY: 'fixture-private-env' },
      },
      { name: 'notes', bearerToken: 'fixture-private-token' },
    ]);
    const [stdio] = await database.db
      .select({ settings: mcpServers.server })
      .from(mcpServers)
      .where(eq(mcpServers.name, 'local-notes'));
    expect(stdio?.settings).toEqual({ version: 2, transport: 'stdio' });
    expect(await store.listConnections('other-tenant')).toEqual([]);
    expect(await store.readSkill('local', 'weekly-report')).toBe('Summarize the week.');
    expect(await store.readSkill('other-tenant', 'weekly-report')).toBeUndefined();
    const connectedManually = await post('/local/mcp/servers', {
      name: 'other-notes',
      url: 'http://127.0.0.1:3030/mcp',
    });
    expect(connectedManually.status).toBe(201);
    expect(await connectedManually.json()).toEqual({ name: 'other-notes' });
    const duplicateMcp = await post('/local/mcp/servers', {
      name: 'other-notes',
      url: 'https://unrelated.example/mcp',
    });
    expect(duplicateMcp.status).toBe(409);
    await duplicateMcp.json();
    const official = await post('/local/plugins/github', {
      name: 'github-fixture',
      bearerToken: 'fixture-official-token',
    });
    expect(official.status).toBe(201);
    await official.json();
    expect(await store.listConnections('local', 'github-fixture')).toEqual([
      {
        name: 'github-fixture',
        url: 'https://api.githubcopilot.com/mcp/',
        officialPlugin: 'github',
        bearerToken: 'fixture-official-token',
      },
    ]);
    expect(await store.listConnections('other-tenant', 'github-fixture')).toEqual([]);
    const [secret] = await database.db
      .select({ envelope: gatewaySecrets.envelope })
      .from(gatewaySecrets)
      .where(eq(gatewaySecrets.name, 'mcp:notes'));
    expect(secret?.envelope).toMatchObject({ ciphertext: expect.any(String) });
    expect(JSON.stringify(secret)).not.toContain('fixture-private-token');
  } finally {
    provider.closeAllConnections();
    provider.close();
    await once(provider, 'close');
    await http.stop('SIGTERM');
    await container.dispose();
  }
}
