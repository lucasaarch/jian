import { and, desc, eq } from 'drizzle-orm';
import { type CommunicationRunner, communicationKey } from '../../core/communications/runner.js';
import type { StreamAgentTurn } from '../../core/llm/stream-agent-turn.js';
import { chatProviderKinds } from '../../core/providers/provider.js';
import type { GatewayDefaults } from '../../core/settings/gateway-defaults.js';
import type { PostgresDatabase } from './postgres-database.js';
import { runs } from './schema.js';

// Resolve the runner lazily. A saved turn may call another agent through the same runtime.
export function communicationRunner({
  database,
  gatewayDefaults,
  stream,
}: {
  database: PostgresDatabase;
  gatewayDefaults: Pick<GatewayDefaults, 'conversationModel'>;
  stream: () => StreamAgentTurn;
}): CommunicationRunner {
  return async ({
    tenantId,
    agentId,
    conversationId,
    requestId,
    text,
    signal,
    source,
    onText,
    model,
  }) => {
    signal?.throwIfAborted();
    const key = communicationKey(source, requestId);
    // A scheduler may have lost its lease after inference committed and before it recorded success.
    const [saved] = await database.db
      .select({
        conversationId: runs.sessionId,
        runId: runs.id,
        text: runs.output,
        input: runs.input,
      })
      .from(runs)
      .where(
        and(
          eq(runs.tenantId, tenantId),
          eq(runs.profileId, agentId),
          eq(runs.requestKey, key),
          eq(runs.status, 'completed'),
        ),
      )
      .limit(1);
    if (saved) {
      if (
        saved.input !== JSON.stringify([text]) ||
        (conversationId && saved.conversationId !== conversationId)
      )
        throw new Error('Conflicting communication request.');
      if (saved.text) await onText?.(saved.text);
      return { text: saved.text ?? '', conversationId: saved.conversationId, runId: saved.runId };
    }
    if (source === 'schedule' && conversationId && !model) {
      const [last] = await database.db
        .select({ selection: runs.modelSelection })
        .from(runs)
        .where(
          and(
            eq(runs.tenantId, tenantId),
            eq(runs.profileId, agentId),
            eq(runs.sessionId, conversationId),
            eq(runs.status, 'completed'),
          ),
        )
        .orderBy(desc(runs.createdAt), desc(runs.id))
        .limit(1);
      const provider = chatProviderKinds.find((p) => p === last?.selection?.provider);
      const { accountId, modelId } = last?.selection ?? {};
      if (provider && typeof modelId === 'string')
        model = { provider, modelId, ...(typeof accountId === 'string' ? { accountId } : {}) };
    }
    const turn = await stream().start({
      tenantId,
      agentId,
      conversationId,
      requestId: key,
      source,
      ...(model ?? (await gatewayDefaults.conversationModel(tenantId, agentId))),
      messages: [{ role: 'user', content: text }],
      abortSignal: signal,
    });
    let output = '';
    for await (const event of turn.events) {
      if (event.type === 'text-delta') {
        output += event.text;
        await onText?.(event.text);
      }
    }
    return { text: output, conversationId: turn.conversationId, runId: turn.runId };
  };
}
