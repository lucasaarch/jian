import { randomBytes, randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { describe, expect, it } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { CompleteChat, CompleteChatCommand } from '../../../src/core/llm/complete-chat.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import { BrowserRequests } from '../../../src/platform/http/browser-requests.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';
import { reservePort, trackHttpServer } from './helpers.js';

describe('Desktop browser actions', () => {
  const track = trackHttpServer();
  const trackReplica = trackHttpServer();
  const redisUrl = process.env.TEST_REDIS_URL;
  it.each(['local', 'cloud'] as const)(
    'binds each answer to its authenticated %s stream',
    async (mode) => verifyDelivery(mode),
  );
  it.skipIf(!redisUrl)(
    'routes competing replies through another replica to the original cloud stream',
    async () => verifyDelivery('cloud', redisUrl),
  );

  it.skipIf(!redisUrl)(
    'finishes an active browser turn during shutdown while rejecting new streams',
    async () => verifyDelivery('cloud', redisUrl, true),
  );

  async function verifyDelivery(mode: 'local' | 'cloud', redis?: string, drain = false) {
    const id = randomUUID();
    const conversationId = randomUUID();
    const token = 'fixture-owner-token-for-the-desktop-chat';
    const port = redis ? await reservePort() : 0;
    const config: JianGatewayConfig = {
      JIAN_REDIS_URL: redis,
      HOST: '127.0.0.1',
      PORT: port,
      JIAN_REPLICA_URL: redis ? `http://127.0.0.1:${port}` : undefined,
      TENANCY_MODE: mode,
      LOG_LEVEL: 'silent',
      DATABASE_DIR: './data/postgres',
      DATABASE_PORT: 54321,
      JIAN_MASTER_KEY: randomBytes(32).toString('base64'),
      JIAN_LOCAL_ACCESS_TOKEN: token,
      CLOUD_PROVISIONING_TOKEN: 'fictional-provisioning-secret-1234',
    };
    const container = createJianContainer(config);
    const messages = [{ role: 'user', content: 'Read the Inspector.' }];
    let saved = '';
    container.register({
      resolveTenant: asValue({
        execute: async (value: string) => (value === token ? 'owner' : 'other'),
      }),
      readAgents: asValue({
        find: async () => ({ id, name: 'Ada', role: '', instructions: '' }),
      }),
      conversationRepository: asValue({
        startTurn: async () => ({
          conversationId,
          runId: randomUUID(),
          attemptId: randomUUID(),
          messages,
          historyRunLengths: [],
        }),
        saveProgress: async () => {},
        completeTurn: async (input: unknown) => {
          saved = JSON.stringify(input);
        },
        failTurn: async () => {},
      }),
      providerModelGateway: asValue({
        async *stream(command: CompleteChatCommand) {
          const offered = command.tools?.some((tool) => tool.name === 'browser_snapshot');
          if (offered && command.messages.at(-1)?.role !== 'tool') {
            yield {
              type: 'tool-call',
              toolName: 'browser_snapshot',
              toolCallId: 'observe-1',
              input: { interactive: true },
            };
            yield { type: 'finish', reason: 'tool-calls' };
            return;
          }
          yield {
            type: 'text-delta',
            text: offered ? JSON.stringify(command.messages.at(-1)) : 'Browser unavailable',
          };
          yield { type: 'finish', reason: 'stop' };
        },
      }),
    });
    container.register({
      agentRuntime: asValue(new AgentRuntime(container.resolve<CompleteChat>('completeChat'))),
    });
    const server = container.resolve<JianHttpServer>('httpServer');
    track(server);
    await server.start();
    let responder = server;
    const post = (path: string, body: unknown, auth = token, target = server) =>
      fetch(target.address + path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(auth ? { authorization: `Bearer ${auth}` } : {}),
        },
        body: JSON.stringify(body),
      });
    const stream = (inspectorBrowser: boolean) =>
      post(`/v1/llm/agents/${id}/conversations/stream`, {
        provider: 'openai',
        modelId: 'test-model',
        messages,
        requestId: randomUUID(),
        inspectorBrowser,
      });
    const ordinary = await (await stream(false)).text();
    expect(ordinary).toContain('Browser unavailable');
    expect(ordinary).not.toContain('browser-request');
    const response = await stream(true);
    expect(response.status).toBe(200);
    const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
    if (!reader) throw new Error('Missing response body');
    let frames = '';
    while (!frames.match(/event: browser-request\ndata: (.+)\n\n/)) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(frames);
      frames += chunk.value;
    }
    const request = JSON.parse(
      frames.split('event: browser-request\ndata: ')[1]?.split('\n')[0] ?? '',
    );
    expect(request).toMatchObject({
      conversationId,
      command: { tool: 'browser_snapshot', input: { interactive: true } },
    });
    if (redis) {
      const port = await reservePort();
      const other = createJianContainer({
        ...config,
        PORT: port,
        JIAN_REPLICA_URL: `http://127.0.0.1:${port}`,
      });
      other.register({ resolveTenant: asValue(container.resolve('resolveTenant')) });
      responder = other.resolve<JianHttpServer>('httpServer');
      trackReplica(responder);
      await responder.start();
    }
    const answer = (auth = token, agent = id, thread = conversationId, target = responder) =>
      post(
        `/v1/agents/${agent}/conversations/${thread}/browser-results`,
        { requestId: request.requestId, reply: { result: 'button Add item' } },
        auth,
        target,
      );
    expect((await answer('')).status).toBe(401);
    if (mode === 'cloud') expect((await answer('other-token')).status).toBe(404);
    expect((await answer(token, randomUUID())).status).toBe(404);
    expect((await answer(token, id, randomUUID())).status).toBe(404);
    if (drain) {
      const stopping = server.stop('SIGTERM');
      expect((await fetch(`${server.address}/health`)).status).toBe(503);
      expect((await stream(false)).status).toBe(503);
      expect((await answer()).status).toBe(200);
      await stopping;
    } else {
      // Joining mid-turn must preserve the stream and its one-use reply.
      const replies = await Promise.all([answer(), answer()]);
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 404]);
      expect((await answer(token, id, conversationId, server)).status).toBe(404);
      expect((await answer()).status).toBe(404);
    }
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      frames += chunk.value;
    }
    expect(frames).toContain('event: finish');
    expect(saved).toContain('button Add item');
    expect(saved).not.toContain(request.requestId);
  }
  it('drops an outstanding request on disconnect', async () => {
    const browser = new BrowserRequests();
    const controller = new AbortController();
    let id = '';
    const call = browser.forStream('tenant', 'agent', controller.signal, async (request) => {
      id = request.requestId;
    });
    const result = call('chat', { tool: 'browser_open', input: {} });
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(browser.answer('tenant', 'agent', 'chat', id, { result: 'late' })).toBe(false);
  });
});
