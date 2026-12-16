import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { JianGatewayConfig } from '#gateway/config.js';
import type { CompleteChatCommand } from '#gateway/core/llm/complete-chat.js';
import { AgentRuntime } from '#gateway/core/runtime/agent-runtime.js';
import { BrowserRequests } from '#gateway/platform/http/browser-requests.js';
import { createLegacyApp } from '../../../bin/legacy-app.js';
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
      DATABASE_DIR: './data/postgres',
      DATABASE_PORT: 54321,
      JIAN_MASTER_KEY: randomBytes(32).toString('base64'),
      JIAN_LOCAL_ACCESS_TOKEN: token,
      CLOUD_PROVISIONING_TOKEN: 'fictional-provisioning-secret-1234',
    };
    const messages = [{ role: 'user' as const, content: 'Read the Inspector.' }];
    let saved = '';
    const app = createLegacyApp(config, {
      resolveTenant: {
        execute: async (value: string) => (value === token ? 'owner' : 'other'),
      },
      createAgentRuntime: (chat) => new AgentRuntime(chat),
      providerModelGateway: {
        listModels: async () => [],
        async complete() {
          throw new Error('This fixture uses streaming.');
        },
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
      },
    });
    vi.spyOn(app.readAgents, 'find').mockResolvedValue({
      id,
      name: 'Ada',
      instructions: '',
      avatar: null,
      archived: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    vi.spyOn(app.conversationRepository, 'startTurn').mockImplementation(async () => ({
      conversationId,
      newConversation: false,
      sources: undefined,
      runId: randomUUID(),
      attemptId: randomUUID(),
      previousProgress: undefined,
      messages,
      historyRunLengths: [],
      checkpointSource: { historyComplete: true, historyRunEnds: [], previous: undefined },
    }));
    vi.spyOn(app.conversationRepository, 'saveProgress').mockResolvedValue(undefined);
    vi.spyOn(app.conversationRepository, 'completeTurn').mockImplementation(async (input) => {
      saved = JSON.stringify(input);
    });
    vi.spyOn(app.conversationRepository, 'failTurn').mockResolvedValue(undefined);
    vi.spyOn(app.conversationRepository, 'readTitleSource').mockResolvedValue(null);
    const server = app.httpServer;
    track(app.gateway);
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
      const other = createLegacyApp(
        {
          ...config,
          PORT: port,
          JIAN_REPLICA_URL: `http://127.0.0.1:${port}`,
        },
        { resolveTenant: app.resolveTenant },
      );
      responder = other.httpServer;
      trackReplica(other.gateway);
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
      const stopping = app.gateway.stop('SIGTERM');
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
