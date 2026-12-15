import { randomUUID } from 'node:crypto';
import { asValue } from 'awilix';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { createJianContainer } from '../../../src/container.js';
import { AutonomyConflictError, type ControlAction } from '../../../src/core/autonomy/store.js';
import type { ProvisionTenantUseCase } from '../../../src/core/tenancy/provision-tenant.js';
import type { JianGatewayConfig } from '../../../src/platform/config/config.js';
import { PostgresAgentRepository } from '../../../src/platform/database/postgres-agent-repository.js';
import { PostgresAutonomyStore } from '../../../src/platform/database/postgres-autonomy-store.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import { PostgresLlmConversationRepository } from '../../../src/platform/database/postgres-llm-conversation-repository.js';
import { runs } from '../../../src/platform/database/schema.js';
import type { JianHttpServer } from '../../../src/platform/http/jian-http-server.js';

export async function expectAutonomy(database: PostgresDatabase, config: JianGatewayConfig) {
  const container = createJianContainer({
    ...config,
    TENANCY_MODE: 'cloud',
    CLOUD_PROVISIONING_TOKEN: 'synthetic-control-provisioning-token',
  });
  container.register('database', asValue(database));
  const provision = container.resolve<ProvisionTenantUseCase>('provisionTenant');
  const owner = await provision.execute(`control${randomUUID().slice(0, 8)}`);
  const other = await provision.execute(`control${randomUUID().slice(0, 8)}`);
  const [agent] = await new PostgresAgentRepository({ database }).list(owner.tenantId);
  if (!agent) throw new Error('The owner has no starter agent.');
  const conversation = await new PostgresLlmConversationRepository({ database }).startTurn({
    tenantId: owner.tenantId,
    agentId: agent.id,
    messages: [{ role: 'user', content: 'Plan the greenhouse layout.' }],
    provider: 'openai-compatible',
    modelId: 'synthetic-model',
    historyBudget: { bytes: 1000, messages: 10 },
  });
  if (!conversation) throw new Error('The conversation did not start.');
  const { conversationId, runId, attemptId } = conversation;
  const scope = { tenantId: owner.tenantId, agentId: agent.id, conversationId, runId, attemptId };
  const store = new PostgresAutonomyStore({ database });
  const server = container.resolve<JianHttpServer>('httpServer');
  const request = (token?: string, action?: unknown, agentId = agent.id) =>
    fetch(`${server.address}/v1/agents/${agentId}/conversations/${conversationId}/control`, {
      method: action ? 'POST' : 'GET',
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(action ? { 'content-type': 'application/json' } : {}),
      },
      body: action ? JSON.stringify(action) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
  const update = async (action: ControlAction) => {
    const response = await request(owner.token, action);
    expect(response.status).toBe(200);
    return response.json();
  };

  try {
    await server.start();
    expect((await request()).status).toBe(401);
    expect((await request(other.token)).status).toBe(404);
    expect((await request(other.token, { action: 'protection', mode: 'full' })).status).toBe(404);
    expect((await request(owner.token, undefined, randomUUID())).status).toBe(404);
    await expect((await request(owner.token)).json()).resolves.toMatchObject({
      protection: 'auto',
      objective: null,
      runId,
    });
    await expect(update({ action: 'protection', mode: 'full' })).resolves.toHaveProperty(
      'protection',
      'full',
    );
    await expect(update({ action: 'protection', mode: 'auto' })).resolves.toHaveProperty(
      'protection',
      'auto',
    );

    const goal = { status: 'active', text: 'Plan the greenhouse layout.' } as const;
    expect((await request(owner.token, { action: 'objective', ...goal })).status).toBe(400);
    await expect(store.read(scope)).resolves.toMatchObject({ objective: null });
    await store.setRunObjective(scope, goal, null);
    const continuations = await Promise.all(
      Array.from({ length: 26 }, () => store.continueObjective(scope)),
    );
    expect(continuations.filter(Boolean)).toHaveLength(25);
    await expect(store.read(scope)).resolves.toMatchObject({
      objective: { status: 'blocked', continuations: 25 },
    });
    const { objective } = await store.read(scope);
    const active = await store.setRunObjective(scope, goal, objective);
    for (const status of ['active', 'completed', 'blocked', 'cancelled']) {
      const write = await request(owner.token, { action: 'objective', status, text: 'Replace it' });
      expect(write.status).toBe(400);
    }
    await expect(store.read(scope)).resolves.toMatchObject({ objective: active });
    await store.setRunObjective(scope, { status: 'cancelled', note: 'No longer needed.' }, active);
    await expect(
      store.setRunObjective(scope, { status: 'completed', note: 'Late report.' }, active),
    ).rejects.toBeInstanceOf(AutonomyConflictError);
    await expect(store.read(scope)).resolves.toMatchObject({ objective: { status: 'cancelled' } });

    const question = {
      id: randomUUID(),
      kind: 'question',
      prompt: 'How many beds?',
      options: ['2', '4'],
    } as const;
    const questionRequest = { ...question, options: [...question.options] };
    await expect(store.request(scope, questionRequest)).resolves.toBeNull();
    const approval = {
      id: randomUUID(),
      kind: 'approval',
      prompt: 'Publish this plan?',
      options: [],
    } as const;
    const approvalRequest = { ...approval, options: [...approval.options] };
    await expect(store.request(scope, approvalRequest)).resolves.toBeNull();
    await expect((await request(owner.token)).json()).resolves.toMatchObject({
      requests: [questionRequest, approvalRequest],
    });
    expect(
      (await request(owner.token, { action: 'approve', id: question.id, approved: true })).status,
    ).toBe(409);
    const answers = await Promise.all([
      request(owner.token, { action: 'answer', id: question.id, answer: '2' }),
      request(owner.token, { action: 'answer', id: question.id, answer: '4' }),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const decidedAnswer = answers[0]?.status === 200 ? '2' : '4';
    await expect(store.request(scope, questionRequest)).resolves.toBe(decidedAnswer);
    await update({ action: 'approve', id: approval.id, approved: false });
    await expect(store.request(scope, approvalRequest)).resolves.toBe('denied');
    await update({ action: 'protection', mode: 'full' });
    await expect(store.approvalDecision(scope, approval.id)).resolves.toBe('denied');

    const worker = {
      id: randomUUID(),
      brief: 'Measure the north wall.',
      status: 'running',
    } as const;
    await store.worker(scope, worker);
    await update({ action: 'cancel-worker', id: worker.id });
    await expect(
      store.worker(scope, { ...worker, status: 'completed', result: 'Five meters' }),
    ).resolves.toEqual({
      ...worker,
      status: 'cancelled',
    });

    const steering = { id: randomUUID(), text: 'Reserve a path for the wheelbarrow.' };
    const steer = { action: 'steer', runId, ...steering } as const;
    await update(steer);
    await update(steer);
    await expect(store.steer(scope, [])).resolves.toEqual([steering]);
    await expect(store.seal(scope, [])).resolves.toBe(false);
    await expect(store.seal(scope, [steering.id])).resolves.toBe(true);
    await expect((await request(owner.token)).json()).resolves.toMatchObject({ steering: [] });
    expect((await request(owner.token, { ...steer, id: randomUUID() })).status).toBe(409);

    await database.db
      .update(runs)
      .set({ leaseUntil: Date.now() - 1 })
      .where(eq(runs.id, runId));
    await expect(store.heartbeat(scope)).resolves.toBe(false);
    await expect(store.read(scope)).resolves.toMatchObject({
      runId: null,
      requests: [],
      workers: [],
    });
    expect((await request(owner.token, { ...steer, id: randomUUID() })).status).toBe(409);

    const replacement = { ...scope, attemptId: randomUUID() };
    await database.db
      .update(runs)
      .set({ leaseOwner: replacement.attemptId, leaseUntil: Date.now() + 10_000 })
      .where(eq(runs.id, runId));
    await expect(store.request(scope, questionRequest)).rejects.toBeInstanceOf(
      AutonomyConflictError,
    );
    await expect(store.readTurn(scope)).rejects.toBeInstanceOf(AutonomyConflictError);
    await expect(store.heartbeat(replacement)).resolves.toBe(true);
    const replacementSteering = { id: randomUUID(), text: 'Add shade cloth.' };
    await update({ ...steer, ...replacementSteering });
    await expect(store.steer(replacement, [])).resolves.toEqual([replacementSteering]);
    await expect(store.request(replacement, questionRequest)).resolves.toBe(decidedAnswer);
  } finally {
    await server.stop('SIGTERM');
    await container.dispose();
  }
}
