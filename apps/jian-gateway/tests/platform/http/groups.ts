import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { expect, vi } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import type { ReadAgentsUseCase } from '../../../src/core/agents/read-agents.js';
import { peerTools } from '../../../src/core/communications/agents.js';
import type { Group, GroupHistory } from '../../../src/core/communications/groups.js';
import type { CommunicationRunner } from '../../../src/core/communications/runner.js';
import type { ProviderModelGateway } from '../../../src/core/llm/ports.js';
import type { ProvisionTenantUseCase } from '../../../src/core/tenancy/provision-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

export async function expectGroups(database: PostgresDatabase, config: JianGatewayConfig) {
  const container = createJianContainer({
    ...config,
    TENANCY_MODE: 'cloud',
    CLOUD_PROVISIONING_TOKEN: 'test-groups-provisioning-token-0000',
  });
  container.register('database', asValue(database));
  vi.spyOn(
    container.resolve<import('../../../src/core/settings/gateway-defaults.js').GatewayDefaults>(
      'gatewayDefaults',
    ),
    'conversationModel',
  ).mockResolvedValue({
    provider: 'openai-compatible',
    modelId: 'synthetic-team',
    accountId: randomUUID(),
  });
  container.register(
    'providerModelGateway',
    asValue<ProviderModelGateway>({
      listModels: async () => [],
      async complete() {
        throw new Error('Streaming only.');
      },
      async *stream({ messages, tools }) {
        const body = JSON.stringify(messages);
        const names = tools?.map((t) => t.name) ?? [];
        if (body.includes('external-probe') && names.length)
          throw new Error('External contact accessed owner tools.');
        if (
          names.some((n) =>
            [
              'ask_agent',
              'send_contact_message',
              'ask_user',
              'spawn_subagent',
              'workspace_skills',
              'coding_workspace',
            ].includes(n),
          )
        )
          throw new Error('Unexpected delegation or external effect.');
        yield {
          type: 'text-delta',
          text: body.includes('Message from')
            ? 'peer-result'
            : body.includes('external-probe')
              ? 'contact-result'
              : 'group-result',
        };
        yield { type: 'finish', reason: 'stop' };
      },
    }),
  );
  const provision = container.resolve<ProvisionTenantUseCase>('provisionTenant');
  const owner = await provision.execute(`team${randomUUID().slice(0, 8)}`);
  const other = await provision.execute(`team${randomUUID().slice(0, 8)}`);
  const agents = container.resolve<ReadAgentsUseCase>('readAgents');
  const server = container.resolve<JianHttpServer>('httpServer');
  const run = container.resolve<CommunicationRunner>('runCommunication');
  const request = (path: string, method = 'GET', body?: unknown, token = owner.token) =>
    fetch(`${server.address}/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  try {
    await server.start();
    const [first] = await agents.list(owner.tenantId);
    const [foreign] = await agents.list(other.tenantId);
    if (!first || !foreign) throw new Error('Expected starter agents.');
    const second = (await (await request('/agents', 'POST', { name: 'Cedar' })).json()) as {
      id: string;
    };
    const input = { name: 'Studio', agentIds: [first.id, second.id] };
    expect((await request('/groups', 'POST', { ...input, agentIds: [foreign.id] })).status).toBe(
      400,
    );
    const group = (await (await request('/groups', 'POST', input)).json()) as Group;
    const route = `/groups/${group.id}`;
    expect((await request(route, 'GET', undefined, other.token)).status).toBe(404);
    const turn = { text: '@Cedar prepare the sketch', requestId: randomUUID() };
    const send = (value: unknown) => request(`${route}/messages`, 'POST', value);
    const replies = await Promise.all([send(turn), send(turn)]);
    for (const response of replies) expect(response.status).toBe(200);
    const read = async () => (await (await request(route)).json()) as GroupHistory;
    expect((await read()).messages).toMatchObject([
      { agentId: null, text: turn.text },
      { agentId: second.id, text: 'group-result', status: 'complete' },
    ]);
    expect((await send({ ...turn, text: 'Different question' })).status).toBe(409);
    expect((await send({ text: 'Share your feedback', requestId: randomUUID() })).status).toBe(200);
    expect(
      (await read()).messages
        .slice(-2)
        .map((m) => m.agentId)
        .sort(),
    ).toEqual(input.agentIds.sort());
    const ask = peerTools(agents, run, owner.tenantId, first.id).find(
      (t) => t.spec.name === 'ask_agent',
    );
    expect(await ask?.execute({ agentId: foreign.id, message: 'Help' })).toHaveProperty('error');
    expect(await ask?.execute({ agentId: second.id, message: 'Help' })).toMatchObject({
      answer: 'peer-result',
    });
    const probe = {
      tenantId: owner.tenantId,
      agentId: first.id,
      requestId: randomUUID(),
      source: 'channel' as const,
      text: 'external-probe',
    };
    const contact = await run(probe);
    expect(contact.text).toBe('contact-result');
    expect(await run(probe)).toEqual(contact);
    await expect(run({ ...probe, text: 'different' })).rejects.toThrow();
    await expect(
      run({ ...probe, source: 'schedule', conversationId: contact.conversationId }),
    ).rejects.toThrow();
    expect((await request(route, 'DELETE')).status).toBe(204);
    expect((await request(route)).status).toBe(404);
  } finally {
    await server.stop('SIGTERM');
    await container.dispose();
  }
}
