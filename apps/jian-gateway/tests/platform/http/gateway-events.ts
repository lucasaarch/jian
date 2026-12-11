import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { LlmConversationRepository } from '../../../src/core/llm/conversation-ports.js';
import type { ProviderRepository } from '../../../src/core/providers/ports.js';
import type { ProvisionTenant } from '../../../src/core/tenancy/provision-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

async function openEvents(baseUrl: string, token: string, cursor?: string) {
  const abort = new AbortController();
  const response = await fetch(`${baseUrl}/v1/events`, {
    headers: {
      authorization: `Bearer ${token}`,
      ...(cursor === undefined ? {} : { 'last-event-id': cursor }),
    },
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8_000)]),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  if (!response.body) throw new Error('Expected an SSE response body');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';

  return {
    close: () => abort.abort(),
    async next(): Promise<unknown> {
      while (true) {
        const end = pending.indexOf('\n\n');
        if (end !== -1) {
          const frame = pending.slice(0, end);
          pending = pending.slice(end + 2);
          const data = frame.split('\n').find((line) => line.startsWith('data: '));
          if (!data) continue;
          const payload = JSON.parse(data.slice(6));
          expect(frame.split('\n')).toContain(`id: ${payload.cursor}`);
          return payload;
        }
        const result = await reader.read();
        if (result.done) throw new Error('The SSE response ended');
        pending += result.value;
      }
    },
  };
}

export async function expectGatewayEvents(
  writer: PostgresDatabase,
  config: JianGatewayConfig,
): Promise<void> {
  // The HTTP gateway owns its database client and observes transactions from another connection.
  const container = createJianContainer({
    ...config,
    TENANCY_MODE: 'cloud',
    CLOUD_PROVISIONING_TOKEN: 'synthetic-provisioning-secret-long-enough',
    DATABASE_URL: `postgres://postgres:jian-local-only@127.0.0.1:${config.DATABASE_PORT}/jian`,
  });
  const server = container.resolve<JianHttpServer>('httpServer');
  const provision = container.resolve<ProvisionTenant>('provisionTenant');
  const streams: Awaited<ReturnType<typeof openEvents>>[] = [];

  try {
    const north = await provision.execute('eventsnorth');
    const south = await provision.execute('eventssouth');
    await server.start();
    const baseUrl = server.address as string;
    const cloudImport = await fetch(`${baseUrl}/v1/local/imports/codex`, {
      headers: { authorization: `Bearer ${north.token}` },
    });
    expect(cloudImport.status).toBe(404);
    await cloudImport.json();
    const connect = async (token: string, cursor?: string) => {
      const stream = await openEvents(baseUrl, token, cursor);
      streams.push(stream);
      return stream;
    };

    expect((await fetch(`${baseUrl}/v1/events`)).status).toBe(401);
    const live = await connect(north.token, '0');
    expect(await live.next()).toMatchObject({
      type: 'change',
      cursor: '1',
      resource: 'agents',
      action: 'created',
    });
    expect(await live.next()).toEqual({ type: 'ready', cursor: '1' });

    const create = async (token: string) => {
      const response = await fetch(`${baseUrl}/v1/agents`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Private Agent' }),
      });
      expect(response.status).toBe(201);
      return ((await response.json()) as { id: string }).id;
    };

    const southAgent = await create(south.token);
    const id = await create(north.token);
    const first = { type: 'change', cursor: '2', resource: 'agents', action: 'created', id };
    expect(await live.next()).toEqual(first);

    const update = (name: string) => sql`
      UPDATE agents SET name = ${name} WHERE tenant_id = ${north.tenantId} AND id = ${id}
    `;
    await expect(
      writer.db.transaction(async (tx) => {
        await tx.execute(update('Rolled back'));
        throw new Error('rollback test');
      }),
    ).rejects.toThrow('rollback test');

    // An earlier transaction commits after a later mutation on a different row.
    // Both notifications must remain visible to a reader that has advanced its cursor.
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let edited = () => {};
    const started = new Promise<void>((resolve) => {
      edited = resolve;
    });
    const early = writer.db.transaction(async (tx) => {
      await tx.execute(update('Committed second'));
      edited();
      await hold;
    });
    let secondId: string;
    try {
      await started;
      secondId = await create(north.token);
      expect(await live.next()).toEqual({ ...first, cursor: '3', id: secondId });
    } finally {
      release();
      await early;
    }
    const third = { ...first, cursor: '4', action: 'updated' };
    expect(await live.next()).toEqual(third);
    live.close();

    const resumed = await connect(north.token, first.cursor);
    expect(await resumed.next()).toEqual({ ...first, cursor: '3', id: secondId });
    expect(await resumed.next()).toEqual(third);
    expect(await resumed.next()).toEqual({ type: 'ready', cursor: third.cursor });
    resumed.close();

    const southResume = await connect(south.token, '2');
    expect(await southResume.next()).toEqual({ type: 'ready', cursor: '2' });
    southResume.close();

    const providers = container.resolve<ProviderRepository>('providerRepository');
    const provider = await providers.connect({
      tenantId: south.tenantId,
      provider: 'openai',
      mode: 'api',
      credentialKind: 'api-key',
      credential: 'synthetic-secret-before',
      label: 'Private provider',
    });
    const resources = await connect(south.token);
    expect(await resources.next()).toMatchObject({ type: 'ready' });
    await providers.update(south.tenantId, provider.id, { credential: 'synthetic-secret-after' });
    expect(await resources.next()).toEqual({
      type: 'change',
      cursor: expect.any(String),
      resource: 'providers',
      action: 'updated',
      id: provider.id,
    });
    await providers.revoke(south.tenantId, provider.id);
    expect(await resources.next()).toMatchObject({
      resource: 'providers',
      action: 'deleted',
      id: provider.id,
    });

    const conversations = container.resolve<LlmConversationRepository>('conversationRepository');
    const scope = { tenantId: south.tenantId, agentId: southAgent };
    const turn = await conversations.startTurn({
      ...scope,
      provider: 'openai',
      modelId: 'synthetic-model',
      messages: [{ role: 'user', content: 'Private prompt' }],
      historyBudget: { bytes: 0, messages: 0 },
    });
    if (!turn) throw new Error('Expected a saved turn');
    const { conversationId, runId } = turn;
    const conversationEvent = {
      type: 'change',
      cursor: expect.any(String),
      resource: 'conversations',
      id: conversationId,
      agentId: southAgent,
    };
    expect(await resources.next()).toEqual({ ...conversationEvent, action: 'created' });
    expect(await resources.next()).toEqual({ ...conversationEvent, action: 'updated' });
    const listUrl = `${baseUrl}/v1/llm/agents/${southAgent}/conversations`;
    const threadUrl = `${listUrl}/${conversationId}`;
    const authorization = { authorization: `Bearer ${south.token}` };
    const list = async (query = '') =>
      (await fetch(listUrl + query, { headers: authorization })).json();
    const patch = (changes: object, token?: string) =>
      fetch(threadUrl, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(changes),
      });
    expect(await list()).toMatchObject([
      { id: conversationId, status: 'running', archived: false },
    ]);
    expect((await patch({ title: 'Unowned' })).status).toBe(401);
    expect((await patch({ title: 'Wrong tenant' }, north.token)).status).toBe(404);
    expect((await patch({ archived: true }, south.token)).status).toBe(409);
    await writer.db.execute(sql`UPDATE runs SET status = 'waiting'
      WHERE tenant_id = ${south.tenantId} AND id = ${runId}`);
    expect(await resources.next()).toEqual({
      ...conversationEvent,
      action: 'updated',
      notice: 'waiting',
    });
    expect(await list()).toMatchObject([{ id: conversationId, status: 'pending' }]);
    await writer.db.execute(sql`UPDATE runs SET status = 'waiting'
      WHERE tenant_id = ${south.tenantId} AND id = ${runId}`);
    expect(await resources.next()).toEqual({ ...conversationEvent, action: 'updated' });
    await writer.db.execute(sql`UPDATE runs SET status = 'running'
      WHERE tenant_id = ${south.tenantId} AND id = ${runId}`);
    expect(await resources.next()).toEqual({ ...conversationEvent, action: 'updated' });

    await conversations.completeTurn({
      ...scope,
      conversationId,
      runId,
      attemptId: turn.attemptId,
      generatedMessages: [{ role: 'assistant', content: 'Private response' }],
      output: 'Private response',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, cachedInputTokens: 0, costUsd: 0 },
    });
    expect(await resources.next()).toEqual({
      ...conversationEvent,
      action: 'updated',
      notice: 'completed',
    });
    expect(await resources.next()).toEqual({
      type: 'change',
      cursor: expect.any(String),
      resource: 'usage',
      action: 'created',
      id: runId,
      agentId: southAgent,
    });
    expect(await list()).toMatchObject([{ id: conversationId, status: 'done' }]);
    expect((await patch({ title: '   ' }, south.token)).status).toBe(400);
    expect(
      (await patch({ title: ' Renamed conversation ', archived: true }, south.token)).status,
    ).toBe(204);
    expect(await resources.next()).toEqual({ ...conversationEvent, action: 'updated' });
    expect(await list()).toEqual([]);
    expect(await list('?includeArchived=true')).toMatchObject([
      {
        id: conversationId,
        title: 'Renamed conversation',
        status: 'done',
        archived: true,
      },
    ]);
    expect((await fetch(threadUrl, { headers: authorization })).status).toBe(200);
    expect((await patch({ archived: false }, south.token)).status).toBe(204);
    expect(await resources.next()).toEqual({ ...conversationEvent, action: 'updated' });
    expect(await list()).toMatchObject([
      { id: conversationId, title: 'Renamed conversation', archived: false },
    ]);
    expect((await fetch(threadUrl, { method: 'DELETE', headers: authorization })).status).toBe(204);
    expect(await resources.next()).toEqual({ ...conversationEvent, action: 'deleted' });
    expect(await resources.next()).toMatchObject({ resource: 'usage', agentId: southAgent });
    resources.close();

    const invalid = await connect(north.token, '12junk');
    expect(await invalid.next()).toEqual({ type: 'reset', cursor: third.cursor });
    invalid.close();

    const future = await connect(north.token, '9223372036854775807');
    expect(await future.next()).toEqual({ type: 'reset', cursor: third.cursor });
    future.close();

    // Fill the retention window through committed writes without producing full entity payloads.
    await writer.db.execute(sql`
      INSERT INTO agents (tenant_id, id, name, instructions, model, identity, context_policy, version)
      SELECT ${north.tenantId}, gen_random_uuid(), n::text, '', '{}', '{}', '{}', 1
      FROM generate_series(1, 1025) AS n
    `);
    const pruned = await connect(north.token, third.cursor);
    expect(await pruned.next()).toEqual({ type: 'reset', cursor: '1029' });

    const paged = await connect(north.token, '950');
    for (let cursor = 951; cursor <= 1029; cursor++) {
      expect(await paged.next()).toMatchObject({ type: 'change', cursor: String(cursor) });
    }
    expect(await paged.next()).toEqual({ type: 'ready', cursor: '1029' });
    paged.close();

    const nextId = randomUUID();
    await writer.db.execute(sql`
      INSERT INTO agents (tenant_id, id, name, instructions, model, identity, context_policy, version)
      VALUES (${north.tenantId}, ${nextId}, 'Synthetic', '', '{}', '{}', '{}', 1)
    `);
    expect(await pruned.next()).toEqual({ ...first, cursor: '1030', id: nextId });
    await server.stop('SIGTERM');
  } finally {
    for (const stream of streams) stream.close();
    await server.stop('SIGTERM');
    await container.resolve<PostgresDatabase>('database').close();
    await container.dispose();
  }
}
