import { randomBytes, randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { describe, expect, it } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { LiveConversation } from '../../../src/core/media/live-conversation.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';
import { tenantSlot } from '../../../src/platform/redis/slot-leases.js';
import { reservePort, trackHttpServer } from './helpers.js';

it('preserves the core-rust placement contract across rolling upgrades', () => {
  expect(['local', 'a', 'alpha', 'tenant0'].map(tenantSlot)).toEqual([862, 192, 400, 445]);
});

describe.skipIf(!process.env.TEST_REDIS_URL)('Gateway replicas', () => {
  const trackFirst = trackHttpServer();
  const trackSecond = trackHttpServer();

  function cluster() {
    const master = randomBytes(32).toString('base64');
    const audio: string[] = [];
    const messages: unknown[] = [];
    const conversationId = randomUUID();
    let voiceSignal: AbortSignal | undefined;
    async function start(name: string, track: ReturnType<typeof trackHttpServer>) {
      const port = await reservePort();
      const container = createJianContainer({
        HOST: '127.0.0.1',
        PORT: port,
        TENANCY_MODE: 'cloud',
        LOG_LEVEL: 'silent',
        DATABASE_DIR: './data/postgres',
        DATABASE_PORT: 54321,
        JIAN_REDIS_URL: process.env.TEST_REDIS_URL,
        JIAN_REPLICA_URL: `http://127.0.0.1:${port}`,
        JIAN_MASTER_KEY: master,
        CLOUD_PROVISIONING_TOKEN: 'synthetic-provisioning-secret-long-enough',
      });
      container.register({
        resolveTenant: asValue({
          execute: async (token: string) => (token.startsWith('fixture-') ? token.slice(8) : null),
        }),
        readGatewayCatalog: asValue({
          execute: async () => ({
            agents: { items: [{ id: randomUUID(), name, role: null, archived: false }], total: 1 },
            providers: { items: [], total: 0 },
          }),
        }),
        codexDeviceAuthenticator: asValue({
          start: async () => ({
            loginId: randomUUID(),
            verificationUrl: 'https://example.com/device',
            userCode: 'fixture',
            intervalSeconds: 60,
          }),
          poll: async () => null,
          forget: () => {},
        }),
        liveConversation: asValue<Pick<LiveConversation, 'connect'>>({
          async connect({ signal }) {
            voiceSignal = signal;
            return {
              audio: (data) => audio.push(data),
              message: async (_id, content) => {
                messages.push(content);
                return { conversationId, delegated: false };
              },
              finish: async () => ({ conversationId }),
            };
          },
        }),
      });
      const server = container.resolve<JianHttpServer>('httpServer');
      track(server);
      await server.start();
      const call = (
        path: string,
        tenant = 'alpha',
        body?: unknown,
        headers: Record<string, string> = {},
        signal?: AbortSignal,
      ) =>
        fetch(`${server.address}/v1/${path}`, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            authorization: `Bearer fixture-${tenant}`,
            ...(body ? { 'content-type': 'application/json' } : {}),
            ...headers,
          },
          body: JSON.stringify(body),
          signal: signal ?? AbortSignal.timeout(4000),
        });
      const catalog = async (tenant: string) => {
        const response = await call('catalog', tenant);
        expect(response.status).toBe(200);
        return (await response.json()).agents.items[0].name;
      };
      return { call, catalog, stop: () => server.stop('SIGTERM') };
    }
    return {
      first: () => start('first', trackFirst),
      second: () => start('second', trackSecond),
      audio,
      messages,
      get signal() {
        return voiceSignal;
      },
    };
  }

  it('keeps one owner across ingress nodes, refuses another hop and releases on shutdown', async () => {
    const group = cluster();
    const a = await group.first();
    expect(await a.catalog('alpha')).toBe('first');
    const b = await group.second();
    expect(
      (await b.call('catalog', 'alpha', undefined, { 'x-jian-replica-hop': '1' })).status,
    ).toBe(503);
    const owners = new Set<string>();
    for (let i = 0; i < 32; i++) {
      const tenant = `tenant${i}`;
      const [left, right] = await Promise.all([a.catalog(tenant), b.catalog(tenant)]);
      expect(left).toBe(right);
      owners.add(left);
    }
    expect(owners).toEqual(new Set(['first', 'second']));
    expect(await b.catalog('alpha')).toBe('first');
    await a.stop();
    await expect.poll(async () => (await b.call('catalog')).status).toBe(200);
    expect(await b.catalog('alpha')).toBe('second');
  });

  it('streams voice through a peer and routes audio, attachments, disconnects and device login', async () => {
    const group = cluster();
    const a = await group.first();
    const login = 'providers/openai/device-login';
    const challenge = await a.call(login, 'alpha', {});
    expect(challenge.status).toBe(200);
    const { loginId } = await challenge.json();
    const b = await group.second();
    expect(await (await b.call(`${login}/${loginId}`)).json()).toEqual({ status: 'pending' });
    expect((await b.call(`${login}/${loginId}`, 'other')).status).toBe(404);
    const input = { agentId: randomUUID(), accountId: randomUUID(), provider: 'openai' };
    const abort = new AbortController();
    try {
      const stream = await b.call(
        'media/live',
        'alpha',
        input,
        {},
        AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
      );
      expect(stream.status).toBe(200);
      const frame = await stream.body?.pipeThrough(new TextDecoderStream()).getReader().read();
      const { sessionId } = JSON.parse(frame?.value?.slice('data: '.length) ?? '{}');
      const path = `media/live/${sessionId}`;
      expect((await a.call('media/live', 'alpha', input)).status).toBe(409);
      const sound = { frames: ['AAE='] };
      expect((await b.call(`${path}/audio`, 'other', sound)).status).toBe(404);
      expect((await b.call(`${path}/audio`, 'alpha', sound)).status).toBe(204);
      expect(group.audio).toEqual(sound.frames);
      const note = {
        id: randomUUID(),
        content: [{ type: 'image', data: 'AAE=', mediaType: 'image/png' }],
      };
      expect((await b.call(`${path}/message`, 'alpha', note)).status).toBe(202);
      expect(group.messages).toEqual([note.content]);
      expect(group.signal?.aborted).toBe(false);
    } finally {
      abort.abort();
    }
    await expect.poll(() => group.signal?.aborted).toBe(true);
  });
});
