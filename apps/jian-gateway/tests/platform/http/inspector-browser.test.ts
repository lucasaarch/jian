import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { describe, expect, it } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { CompleteChat, CompleteChatCommand } from '../../../src/core/llm/complete-chat.js';
import { AgentRuntime } from '../../../src/core/runtime/agent-runtime.js';
import { BrowserRequests } from '../../../src/platform/http/browser-requests.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';
import { trackHttpServer } from './helpers.js';

describe('Desktop browser actions', () => {
  const track = trackHttpServer();
  it.each(['local', 'cloud'] as const)(
    'delivers only live requests and binds each answer to its authenticated %s stream',
    async (mode) => {
      const id = randomUUID();
      const conversationId = randomUUID();
      const token = 'fixture-owner-token-for-the-desktop-chat';
      const container = createJianContainer({
        HOST: '127.0.0.1',
        PORT: 0,
        TENANCY_MODE: mode,
        LOG_LEVEL: 'silent',
        DATABASE_DIR: './data/postgres',
        DATABASE_PORT: 54321,
        JIAN_MASTER_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        JIAN_LOCAL_ACCESS_TOKEN: token,
        CLOUD_PROVISIONING_TOKEN: 'fictional-provisioning-secret-1234',
      });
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
      const post = (path: string, body: unknown, auth = token) =>
        fetch(server.address + path, {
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
      const answer = (auth = token, agent = id, thread = conversationId) =>
        post(
          `/v1/agents/${agent}/conversations/${thread}/browser-results`,
          { requestId: request.requestId, reply: { result: 'button Add item' } },
          auth,
        );
      expect((await answer('')).status).toBe(401);
      if (mode === 'cloud') expect((await answer('other-token')).status).toBe(404);
      expect((await answer(token, randomUUID())).status).toBe(404);
      expect((await answer(token, id, randomUUID())).status).toBe(404);
      expect((await answer()).status).toBe(200);
      expect((await answer()).status).toBe(404);
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        frames += chunk.value;
      }
      expect(frames).toContain('event: finish');
      expect(saved).toContain('button Add item');
      expect(saved).not.toContain(request.requestId);
    },
  );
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
