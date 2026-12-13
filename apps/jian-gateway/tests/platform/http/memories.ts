import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { and, eq, sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { ChatMessage, ProviderModelGateway } from '../../../src/core/llm/ports.js';
import type { Memory } from '../../../src/core/memories/memory.js';
import type { ProvisionTenantUseCase } from '../../../src/core/tenancy/provision-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import { memories } from '../../../src/platform/database/schema.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

export async function expectMemories(database: PostgresDatabase, config: JianGatewayConfig) {
  const container = createJianContainer({
    ...config,
    TENANCY_MODE: 'cloud',
    CLOUD_PROVISIONING_TOKEN: 'synthetic-memory-provisioning-token',
  });
  const recalled = new Map<string, string>();
  container.register('database', asValue(database));
  container.register(
    'providerModelGateway',
    asValue<ProviderModelGateway>({
      listModels: async () => [],
      async complete() {
        throw new Error('The fixture uses streaming.');
      },
      async *stream(input) {
        if (
          input.messages.some(
            ({ role, content }) =>
              role === 'system' &&
              typeof content === 'string' &&
              content.startsWith('Write a short title'),
          )
        ) {
          yield { type: 'text-delta', text: 'Workshop notes' };
          yield { type: 'finish', reason: 'stop' };
          return;
        }
        const systems = input.messages.filter(({ role }) => role === 'system');
        const prefix = systems.map(({ content }) => content).join('\n');
        recalled.set(input.modelId, prefix);
        const completedTools = input.messages.filter(({ role }) => role === 'tool');
        if (input.modelId === 'memory-tools' && completedTools.length < 3) {
          const tool = [
            { name: 'search_memory_tools', input: { query: 'all' } },
            { name: 'load_skill', input: { name: 'memory-keeping' } },
            {
              name: 'run_memory_program',
              input: {
                tools: ['memory.get_memory', 'memory.remember'],
                code: `const old = mcp.call('memory.get_memory', { key: 'greenhouse' });
              const saved = mcp.call('memory.remember', { key: 'water-schedule',
                expectedVersion: 0, content: 'Inspect the greenhouse at dawn.', flash: true });
              return { read: old.key, saved: saved.key };`,
              },
            },
          ][completedTools.length];
          if (!tool) throw new Error('Expected a memory tool.');
          expect(input.tools?.map(({ name }) => name)).toContain(tool.name);
          yield {
            type: 'tool-call',
            toolName: tool.name,
            toolCallId: `memory-${completedTools.length}`,
            input: tool.input,
          };
          yield { type: 'finish', reason: 'tool-calls' };
        } else {
          yield { type: 'text-delta', text: 'Ready.' };
          yield { type: 'finish', reason: 'stop' };
        }
      },
    }),
  );

  const provision = container.resolve<ProvisionTenantUseCase>('provisionTenant');
  const owner = await provision.execute(`memory${randomUUID().slice(0, 8)}`);
  const otherTenant = await provision.execute(`memory${randomUUID().slice(0, 8)}`);
  const server = container.resolve<JianHttpServer>('httpServer');
  const request = (path: string, token?: string, method = 'GET', body?: unknown) =>
    fetch(`http://127.0.0.1:${config.PORT}/v1${path}`, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
  const createAgent = async (token: string, name: string) => {
    const response = await request('/agents', token, 'POST', { name });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };

  try {
    await server.start();
    const agentId = await createAgent(owner.token, 'Basil');
    const peerId = await createAgent(owner.token, 'Mira');
    const address = `/agents/${agentId}/memories`;
    const peerAddress = `/agents/${peerId}/memories`;
    const put = (key: string, body: unknown) =>
      request(`${address}/${key}`, owner.token, 'PUT', body);
    const read = async (key: string): Promise<Memory> => {
      const response = await request(`${address}/${key}`, owner.token);
      expect(response.status).toBe(200);
      return response.json() as Promise<Memory>;
    };
    const recall = (id: string, modelId: string, content: ChatMessage['content']) =>
      request(`/llm/agents/${id}/conversations/stream`, owner.token, 'POST', {
        provider: 'openai-compatible',
        modelId,
        messages: [{ role: 'user', content }],
      });

    expect((await request(address)).status).toBe(401);
    expect(
      (
        await request(`${address}/greenhouse`, undefined, 'PUT', {
          content: 'Unauthorized',
          expectedVersion: 0,
        })
      ).status,
    ).toBe(401);
    expect((await request(address, otherTenant.token)).status).toBe(404);
    expect(
      (
        await request(`${address}/greenhouse`, otherTenant.token, 'PUT', {
          content: 'Foreign',
          expectedVersion: 0,
        })
      ).status,
    ).toBe(404);

    expect(
      (await put('greenhouse', { content: '**Greenhouse** opens on Friday.', expectedVersion: 0 }))
        .status,
    ).toBe(200);
    expect(
      (await put('access', { content: 'The copper key opens the side door.', expectedVersion: 0 }))
        .status,
    ).toBe(200);
    expect(
      (await put('sign-in', { content: 'Visitors wear purple badges.', expectedVersion: 0 }))
        .status,
    ).toBe(200);
    expect(
      (
        await put('expired', {
          content: 'Greenhouse has a cancelled tour.',
          expectedVersion: 0,
          flash: true,
        })
      ).status,
    ).toBe(200);

    const page = async (suffix: string) => (await request(address + suffix, owner.token)).json();
    expect(await page('?limit=1')).toMatchObject({ items: [expect.any(Object)], nextOffset: 1 });
    expect(await page('?kind=flash')).toMatchObject({ items: [{ key: 'expired' }] });
    expect(await (await request(`${peerAddress}?query=do`, owner.token)).json()).toEqual({
      items: [],
      nextOffset: null,
    });

    const greenhouse = await read('greenhouse');
    const race = await Promise.all([
      put('greenhouse', {
        content: 'Greenhouse is open Friday.',
        expectedVersion: greenhouse.version,
      }),
      put('greenhouse', {
        content: 'Greenhouse is closed on Monday.',
        expectedVersion: greenhouse.version,
      }),
    ]);
    expect(race.map(({ status }) => status).sort()).toEqual([200, 409]);
    const edited = await read('greenhouse');
    expect(edited.version).toBeGreaterThan(greenhouse.version);
    expect(
      (
        await put('greenhouse', {
          content: 'Passing detail',
          expectedVersion: edited.version,
          flash: true,
        })
      ).status,
    ).toBe(409);
    const flash = await read('expired');
    const originalExpiry = flash.expiresAt;
    expect(originalExpiry).toEqual(expect.any(String));
    expect(
      (
        await put('expired', {
          content: 'Greenhouse tour cancelled.',
          expectedVersion: flash.version,
        })
      ).status,
    ).toBe(200);
    const expired = await read('expired');
    expect(expired.expiresAt).toBe(originalExpiry);

    const link = (key: string, linkedKey: string, method = 'PUT') =>
      request(`${address}/${key}/links/${linkedKey}`, owner.token, method);
    expect((await link('greenhouse', 'greenhouse')).status).toBe(400);
    expect((await link('greenhouse', 'access')).status).toBe(200);
    expect((await link('access', 'sign-in')).status).toBe(200);
    expect((await link('greenhouse', 'expired')).status).toBe(200);
    await database.db
      .update(memories)
      .set({ expiresAt: sql`statement_timestamp() - interval '1 minute'` })
      .where(and(eq(memories.profileId, agentId), eq(memories.key, 'expired')));
    expect((await request(`${address}/expired`, owner.token)).status).toBe(404);
    expect(await page('?kind=flash')).toEqual({ items: [], nextOffset: null });
    expect((await read('greenhouse')).links).toEqual(['access']);

    const ran = await recall(agentId, 'memory-tools', [
      { type: 'text', text: 'Greenhouse opening?' },
    ]);
    expect(ran.status).toBe(200);
    const stream = await ran.text();
    expect(stream).toContain('memory.forget_memory');
    const events: unknown[] = stream
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data: {'))
      .map((line) => JSON.parse(line.slice(6)) as unknown);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool-result',
        toolName: 'load_skill',
        output: expect.objectContaining({
          name: 'memory-keeping',
          instructions: expect.stringMatching(/\S/),
        }),
      }),
    );
    expect(stream).toContain('"result":{"read":"greenhouse","saved":"water-schedule"}');
    const context = recalled.get('memory-tools');
    expect(context).toContain('Greenhouse');
    expect(context).toContain('copper key');
    expect(context).not.toContain('purple badges');
    expect(context).not.toContain('tour cancelled');
    const saved = await read('water-schedule');
    expect(saved).toMatchObject({
      content: 'Inspect the greenhouse at dawn.',
      expiresAt: expect.any(String),
    });
    expect(saved.sourceConversationId).toBeTruthy();
    const peer = await recall(peerId, 'peer-memory', 'Greenhouse');
    expect(peer.status).toBe(200);
    expect(await peer.text()).toContain('Ready.');
    expect(recalled.get('peer-memory')).not.toContain('copper key');

    expect(
      (
        await put('water-schedule', {
          content: saved.content,
          expectedVersion: saved.version,
          flash: false,
        })
      ).status,
    ).toBe(200);
    expect((await read('water-schedule')).expiresAt).toBeNull();
    expect(
      (
        await put('expired', {
          content: 'New note after expiry.',
          expectedVersion: 0,
          flash: true,
          expiresInHours: 2,
        })
      ).status,
    ).toBe(200);
    expect(
      (await put('expired', { content: 'Stale draft', expectedVersion: expired.version })).status,
    ).toBe(409);
    expect((await read('expired')).content).toBe('New note after expiry.');
    expect((await link('access', 'sign-in', 'DELETE')).status).toBe(200);
    expect((await read('sign-in')).links).toEqual([]);

    const forget = (version: number) =>
      request(`${address}/access?expectedVersion=${version}`, owner.token, 'DELETE');
    const access = await read('access');
    expect((await forget(edited.version)).status).toBe(409);
    expect((await forget(access.version)).status).toBe(204);
    expect(
      (await put('access', { content: 'A replacement note.', expectedVersion: 0 })).status,
    ).toBe(200);
    expect((await forget(access.version)).status).toBe(409);
    expect((await read('greenhouse')).links).toEqual([]);

    const feed = async (includeMemories: boolean) => {
      const response = await fetch(
        `http://127.0.0.1:${config.PORT}/v1/events${includeMemories ? '?includeMemories=true' : ''}`,
        {
          headers: { authorization: `Bearer ${owner.token}`, 'last-event-id': '0' },
          signal: AbortSignal.timeout(5_000),
        },
      );
      if (!response.body) throw new Error('Expected an event stream.');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let events = '';
      try {
        while (!events.includes('"type":"ready"')) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error('Replay ended before ready.');
          events += chunk.value;
        }
      } finally {
        await reader.cancel();
      }
      return events;
    };
    expect(await feed(true)).toContain('"resource":"memories"');
    expect(await feed(false)).not.toContain('"resource":"memories"');
  } finally {
    await server.stop('SIGTERM');
    await container.dispose();
  }
}
