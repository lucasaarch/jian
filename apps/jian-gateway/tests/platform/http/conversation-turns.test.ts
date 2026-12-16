import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { Client } from 'pg';
import { afterEach, expect, it } from 'vitest';
import { createJianApp } from '#gateway/app.js';
import { readConfig } from '#gateway/config.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function database(connectionString: string) {
  const name = `jian_turns_${randomBytes(6).toString('hex')}`;
  const admin = new Client({ connectionString });
  await admin.connect();
  cleanup.push(async () => {
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  });
  await admin.query(`CREATE DATABASE "${name}"`);
  const url = new URL(connectionString);
  url.pathname = `/${name}`;
  return String(url);
}

function writeText(reply: ServerResponse, text: string) {
  reply.write(
    `data: ${JSON.stringify({
      id: 'fixture',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'fixture-model',
      choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
    })}\n\n`,
  );
}

function finish(reply: ServerResponse) {
  reply.write(
    `data: ${JSON.stringify({
      id: 'fixture',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'fixture-model',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    })}\n\n`,
  );
  reply.end('data: [DONE]\n\n');
}

async function modelFixture() {
  const held = new Map<string, ServerResponse>();
  const prompts: string[] = [];
  const http = createServer(async (request, reply) => {
    if (request.method !== 'POST' || !request.url?.includes('/chat/completions')) {
      reply.writeHead(404).end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const payload = JSON.parse(Buffer.concat(chunks).toString()) as {
      messages: { role: string; content: unknown }[];
    };
    const last = payload.messages.filter(({ role }) => role === 'user').at(-1);
    const prompt =
      typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '');
    const instructions = payload.messages.filter(({ role }) => role === 'system');
    const title = instructions.some(({ content }) => /title/i.test(String(content)));

    reply.writeHead(200, { 'content-type': 'text/event-stream' });
    if (!title) prompts.push(prompt);
    if (!title && (prompt.includes('first segment') || prompt.includes('stop me'))) {
      const key = prompt.includes('first segment') ? 'first' : 'stop';
      held.set(key, reply);
      writeText(reply, key === 'first' ? 'First answer' : 'Saved partial');
      return;
    }

    writeText(reply, title ? 'A generated title' : 'Follow-up answer');
    finish(reply);
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  cleanup.push(async () => {
    for (const response of held.values()) response.destroy();
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('Expected a test listener');

  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    finishHeld(key: string) {
      const response = held.get(key);
      if (!response) throw new Error('Expected an in-flight provider response');
      finish(response);
      held.delete(key);
    },
    async closeHeld() {
      for (const response of held.values()) response.destroy();
      held.clear();
    },
    prompts,
  };
}

type SseFrame = { id: string; event: { type: string; [key: string]: unknown } };

async function readSse(response: Response) {
  expect(response.status).toBe(200);
  if (!response.body) throw new Error('Expected the Gateway SSE response');
  const reader = response.body.getReader();
  cleanup.push(async () => {
    await reader.cancel().catch(() => {});
  });
  const decoder = new TextDecoder();
  let buffer = '';

  async function next(): Promise<SseFrame | null> {
    for (;;) {
      const boundary = buffer.indexOf('\n\n');
      if (boundary >= 0) {
        const entry = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const id = entry.match(/^id: (.+)$/m)?.[1];
        const data = entry.match(/^data: (.+)$/m)?.[1];
        if (id && data) return { id, event: JSON.parse(data) };
        continue;
      }
      const chunk = await reader.read();
      if (chunk.done) return null;
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  }

  return {
    next,
    async until(type: string) {
      for (;;) {
        const frame = await next();
        if (!frame) throw new Error(`Stream ended before ${type}`);
        if (frame.event.type === type) return frame;
        if (frame.event.type === 'error') throw new Error(String(frame.event.error));
      }
    },
  };
}

it.skipIf(!databaseUrl)(
  'replays an executing conversation on another listener, applies steering, and saves ordered history',
  async () => {
    if (!databaseUrl) return;
    const upstream = await modelFixture();
    const accessToken = randomBytes(32).toString('base64url');
    const config = readConfig({
      PORT: '0',
      DATABASE_URL: await database(databaseUrl),
      JIAN_LOCAL_ACCESS_TOKEN: accessToken,
      JIAN_MASTER_KEY: randomBytes(32).toString('base64'),
      JIAN_REDIS_URL: redisUrl,
    });
    const first = createJianApp(config);
    const second = createJianApp(config);
    cleanup.push(
      () => first.stop('SIGTERM'),
      () => second.stop('SIGTERM'),
      upstream.closeHeld,
    );
    const origin = await first.start();
    const replica = await second.start();
    function call(base: string, path: string, init?: RequestInit) {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${accessToken}`);
      if (init?.body) headers.set('content-type', 'application/json');
      const timeout = AbortSignal.timeout(12_000);
      return fetch(base + path, {
        ...init,
        headers,
        signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      });
    }
    function send(base: string, path: string, body: unknown, signal?: AbortSignal) {
      return call(base, path, { method: 'POST', body: JSON.stringify(body), signal });
    }

    const agentReply = await send(origin, '/v1/agents', {
      name: 'Fixture agent',
      instructions: 'Answer directly.',
    });
    expect(agentReply.status).toBe(201);
    const { id: agentId } = (await agentReply.json()) as { id: string };
    const providerReply = await send(origin, '/v1/providers', {
      provider: 'openai-compatible',
      mode: 'api',
      credential: 'fixture-key',
      baseUrl: upstream.baseUrl,
    });
    expect(providerReply.status).toBe(201);
    const { id: accountId } = (await providerReply.json()) as { id: string };
    const model = { provider: 'openai-compatible', accountId, modelId: 'fixture-model' };
    const streamPath = `/v1/llm/agents/${agentId}/conversations/stream`;
    const requestId = randomUUID();
    const initial = { ...model, requestId, messages: [{ role: 'user', content: 'first segment' }] };
    const transport = new AbortController();
    const primary = await readSse(await send(origin, streamPath, initial, transport.signal));
    const opened = await primary.until('conversation');
    const conversationId = String(opened.event.conversationId);
    const partial = await primary.until('text-delta');
    expect(partial.event).toMatchObject({ text: 'First answer' });
    transport.abort();

    const controlPath = `/v1/agents/${agentId}/conversations/${conversationId}/control`;
    const control = (await (await call(replica, controlPath)).json()) as {
      runId: string;
      requestId: string;
    };
    expect(control).toMatchObject({ runId: expect.any(String), requestId });
    const followUp = {
      action: 'steer',
      id: randomUUID(),
      runId: control.runId,
      text: 'second segment',
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const accepted = await send(replica, controlPath, followUp);
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({
        steering: [{ id: followUp.id, text: followUp.text }],
      });
    }
    expect(
      (
        await send(replica, streamPath, {
          ...initial,
          messages: [{ role: 'user', content: 'different' }],
        })
      ).status,
    ).toBe(409);

    const replayPath = `/v1/llm/agents/${agentId}/turns/${control.runId}/events`;
    const replay = await readSse(
      await call(replica, replayPath, { headers: { 'Last-Event-ID': partial.id } }),
    );
    upstream.finishHeld('first');
    expect(await replay.next()).toMatchObject({
      event: { type: 'steering', text: 'second segment', newSegment: true },
    });
    expect((await replay.until('text-delta')).event).toMatchObject({ text: 'Follow-up answer' });
    expect((await replay.until('usage')).event).toMatchObject({
      usage: { inputTokens: 20, outputTokens: 8 },
    });
    expect((await replay.until('finish')).event).toMatchObject({ reason: 'stop' });
    expect(upstream.prompts.filter((prompt) => prompt.includes('first segment'))).toHaveLength(1);
    expect(upstream.prompts.filter((prompt) => prompt.includes('second segment'))).toHaveLength(1);

    const historyPath = `/v1/llm/agents/${agentId}/conversations/${conversationId}`;
    const history = await (await call(replica, historyPath)).json();
    expect(history).toMatchObject([
      { role: 'user', content: 'first segment' },
      { role: 'assistant', content: 'First answer' },
      { role: 'user', content: 'second segment' },
      { role: 'assistant', content: 'Follow-up answer' },
    ]);

    const secondRequestId = randomUUID();
    const stopInput = {
      ...model,
      requestId: secondRequestId,
      conversationId,
      messages: [{ role: 'user', content: 'stop me' }],
    };
    const streaming = await readSse(await send(origin, streamPath, stopInput));
    await streaming.until('text-delta');
    const stopPath = `/v1/llm/agents/${agentId}/turns/${secondRequestId}`;
    expect((await call(replica, stopPath, { method: 'DELETE' })).status).toBe(204);
    expect((await streaming.until('finish')).event).toMatchObject({ reason: 'cancelled' });
    const stoppedHistory = await (await call(replica, historyPath)).json();
    expect(stoppedHistory).toMatchObject([
      ...history,
      { role: 'user', content: 'stop me' },
      { role: 'assistant', content: 'Saved partial' },
    ]);

    const cancelledBeforeStart = randomUUID();
    expect(
      (
        await call(replica, `/v1/llm/agents/${agentId}/turns/${cancelledBeforeStart}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(204);
    expect(
      (await send(origin, streamPath, { ...initial, requestId: cancelledBeforeStart })).status,
    ).toBe(409);

    // Admit with one worker online to fix the owner before adding a replay replica.
    await second.stop('SIGTERM');
    const duringShutdown = {
      ...model,
      requestId: randomUUID(),
      conversationId,
      messages: [{ role: 'user', content: 'stop me during shutdown' }],
    };
    const interrupted = await readSse(await send(origin, streamPath, duringShutdown));
    const lastVisibleFrame = await interrupted.until('text-delta');
    const active = (await (await call(origin, controlPath)).json()) as { runId: string };
    const replacement = createJianApp(config);
    cleanup.push(() => replacement.stop('SIGTERM'));
    const resumedOrigin = await replacement.start();

    await first.stop('SIGTERM');
    const recovered = await readSse(
      await call(resumedOrigin, `/v1/llm/agents/${agentId}/turns/${active.runId}/events`, {
        headers: { 'Last-Event-ID': lastVisibleFrame.id },
      }),
    );
    expect((await recovered.until('error')).event).toMatchObject({ type: 'error' });
    const finalHistory = (await (await call(resumedOrigin, historyPath)).json()) as unknown[];
    expect(finalHistory.slice(-2)).toMatchObject([
      { role: 'user', content: 'stop me during shutdown' },
      { role: 'assistant', content: 'Saved partial' },
    ]);
  },
  40_000,
);
