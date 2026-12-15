import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { InvalidChatRequestError } from '../../../src/core/llm/complete-chat.js';
import type { PostgresDatabase } from '../../../src/platform/database/postgres-database.js';
import { PostgresGatewayEventRepository } from '../../../src/platform/database/postgres-gateway-event-repository.js';
import { PostgresLiveCallHistory } from '../../../src/platform/database/postgres-live-call-history.js';
import { PostgresLlmConversationRepository } from '../../../src/platform/database/postgres-llm-conversation-repository.js';
import { agents } from '../../../src/platform/database/schema.js';

export async function expectLiveCallHistory(database: PostgresDatabase) {
  const tenantId = 'local';
  const [agent] = await database.db
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.tenantId, tenantId))
    .limit(1);
  if (!agent) throw new Error('Expected the fixture agent.');
  const agentId = agent.id;
  const calls = new PostgresLiveCallHistory({ database });
  const conversations = new PostgresLlmConversationRepository({ database });
  const conversationId = await calls.open(tenantId, agentId);
  const scope = { tenantId, agentId, conversationId };
  const model = { provider: 'openai', modelId: 'demo-model' };
  const historyBudget = { bytes: 200_000, messages: 50 };
  const delegation = await conversations.startTurn({
    ...scope,
    ...model,
    messages: [{ role: 'user', content: 'Internal request for the report skill.' }],
    purpose: 'live-delegation',
    historyBudget,
  });
  if (!delegation) throw new Error('Expected the delegated turn.');
  await conversations.completeTurn({
    ...scope,
    runId: delegation.runId,
    attemptId: delegation.attemptId,
    generatedMessages: [{ role: 'assistant', content: 'Internal result from the skill.' }],
    output: 'Internal result from the skill.',
    purpose: 'live-delegation',
    usage: {
      inputTokens: 8,
      outputTokens: 5,
      totalTokens: 13,
      cachedInputTokens: 0,
      costUsd: null,
    },
  });
  const transcript = 'Caller: When is the release?\nAgent: On Friday.';
  const callId = await calls.save(scope, transcript, 42_500);
  if (!callId) throw new Error('Expected a saved call.');
  const read = () => conversations.read(tenantId, agentId, conversationId);
  expect(await read()).toEqual([
    {
      id: callId,
      role: 'user',
      content: '',
      createdAt: expect.any(String),
      liveCall: { durationMs: 42_500 },
    },
  ]);
  await calls.saveSummary({ ...scope, tenantId: 'another-tenant' }, callId, 'Wrong tenant.');
  expect((await read())?.[0]?.liveCall?.summary).toBeUndefined();
  const feed = new PostgresGatewayEventRepository({ database });
  const beforeSummary = (await feed.read(tenantId)).highWater;
  await calls.saveSummary(scope, callId, 'The release is scheduled for Friday.');
  expect((await read())?.[0]?.liveCall?.summary).toBe('The release is scheduled for Friday.');
  expect((await feed.read(tenantId, beforeSummary)).changes).toContainEqual(
    expect.objectContaining({
      resource: 'conversations',
      action: 'updated',
      id: conversationId,
      agentId,
    }),
  );
  const followUp = { role: 'user' as const, content: 'When was that again?' };
  const id = randomUUID();
  const image = [
    { type: 'image' as const, mediaType: 'image/png', data: 'AAAA', filename: 'fixture.png' },
  ];
  await expect(calls.saveMessage(scope, id, image, true)).resolves.toBe(true);
  await expect(calls.saveMessage(scope, id, image, true)).resolves.toBe(false);
  await expect(calls.saveMessage(scope, id, 'Different text', false)).rejects.toThrow(
    InvalidChatRequestError,
  );
  expect((await read())?.filter((message) => message.id === id)).toEqual([
    { id, role: 'user', content: image, liveDelegated: true, createdAt: expect.any(String) },
  ]);
  expect(
    (await conversations.startTurn({ ...scope, ...model, messages: [followUp], historyBudget }))
      ?.messages,
  ).toEqual([
    { role: 'user', content: `Live call transcript:\n${transcript}` },
    { role: 'user', content: image },
    followUp,
  ]);
}
