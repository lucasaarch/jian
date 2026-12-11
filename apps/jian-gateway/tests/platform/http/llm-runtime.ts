import { once } from 'node:events';
import { createServer } from 'node:http';
import { asValue } from 'awilix';
import { desc, eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import { runs } from '../../../src/platform/database/schema.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

export async function expectLlmRuntime(database: PostgresDatabase, config: JianGatewayConfig) {
  let receivedToolOutput: string | undefined;
  let receivedAuthorization: string | undefined;
  let receivedEffort: string | undefined;
  let receivedAttachment = false;
  let upstreamOpened = false;
  let upstreamClosed = false;
  const provider = createServer(async (request, reply) => {
    receivedAuthorization = request.headers.authorization;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      messages: { role: string; content: string }[];
      reasoning_effort?: string;
    };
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
      upstreamOpened = true;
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
    const response = await post(`${path}/stream`, command);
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
    const conversationId = events[0]?.conversationId;
    const history = await fetch(`${url}${path}/${conversationId}`);
    const rows = (await history.json()) as { id: string; role: string; content: unknown }[];
    expect(rows.map(({ role }) => role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(rows[0]?.content).toEqual(command.messages[0]?.content);
    const older = await fetch(`${url}${path}/${conversationId}?before=${rows.at(-1)?.id}`);
    expect(await older.json()).toHaveLength(3);
    const continued = await post(`${path}/stream`, { ...command, conversationId });
    expect(continued.status).toBe(200);
    expect(await continued.text()).toContain('event: finish');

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
    const interruptedBody = interrupted.text().catch((error: unknown) => error);
    await expect.poll(() => upstreamOpened).toBe(true);
    const busy = await post(`${path}/stream`, { ...command, conversationId });
    expect(busy.status).toBe(409);
    await busy.json();
    abort.abort();
    expect(await interruptedBody).toBeInstanceOf(Error);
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
  } finally {
    provider.closeAllConnections();
    provider.close();
    await once(provider, 'close');
    await http.stop('SIGTERM');
    await container.dispose();
  }
}
