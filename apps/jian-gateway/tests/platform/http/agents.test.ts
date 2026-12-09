import { describe, expect, it } from 'vitest';
import type { CreateAgentUseCase } from '../../../src/core/agents/create-agent.js';
import { startTestHttpServer, testCreateAgent, trackHttpServer } from './helpers.js';

describe('POST /v1/agents', () => {
  const trackServer = trackHttpServer();

  it('creates an agent through its HTTP contract', async () => {
    const started = await startTestHttpServer();
    trackServer(started.server);

    const response = await fetch(`${started.baseUrl}/v1/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Ada',
        role: 'developer',
        avatar: 'bot:shape=orb&color=pearl',
      }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      id: '2d4ab9e6-ade9-4d67-a03c-08a270f71072',
      name: 'Ada',
      description: '',
      role: 'developer',
      instructions: '',
      avatar: 'bot:shape=orb&color=pearl',
      archived: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const invalidRole = await fetch(`${started.baseUrl}/v1/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ada', role: 'chef' }),
    });
    expect(invalidRole.status).toBe(400);
    expect(await invalidRole.json()).toEqual({ error: 'Invalid request' });
  });

  it('rejects missing tenant credentials and uses the resolved tenant', async () => {
    let createdTenant: string | undefined;
    const createAgent: CreateAgentUseCase = {
      execute: async (command) => {
        createdTenant = command.tenantId;
        return testCreateAgent.execute(command);
      },
    };
    const started = await startTestHttpServer({
      mode: 'cloud',
      createAgent,
      resolveTenant: {
        execute: async (token) => (token === 'jo_tenant_token' ? 'tenant01' : null),
      },
    });
    trackServer(started.server);

    const unauthorized = await fetch(`${started.baseUrl}/v1/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ada' }),
    });
    expect(unauthorized.status).toBe(401);

    const authorized = await fetch(`${started.baseUrl}/v1/agents`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer jo_tenant_token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'Ada' }),
    });
    expect(authorized.status).toBe(201);
    expect(createdTenant).toBe('tenant01');
  });
});
