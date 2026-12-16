import { and, desc, eq } from 'drizzle-orm';
import { channelModelSchema } from '#gateway/core/autonomy/store.js';
import { type CommunicationRunner, communicationKey } from '#gateway/core/communications/runner.js';
import type { StreamAgentTurn } from '#gateway/core/llm/stream-agent-turn.js';
import { chatProviderKinds } from '#gateway/core/providers/provider.js';
import type { GatewayDefaults } from '#gateway/core/settings/gateway-defaults.js';
import { channelBrowser } from '#gateway/platform/channels/channel-browser.js';
import type { LegacyDatabase } from '#gateway/platform/database/legacy-database.js';
import { runs, sessions } from '#gateway/platform/database/schema.js';

// Resolve the runner lazily. A saved turn may call another agent through the same runtime.
export function communicationRunner({
  database,
  gatewayDefaults,
  stream,
}: {
  database: LegacyDatabase;
  gatewayDefaults: Pick<GatewayDefaults, 'conversationModel'>;
  stream: () => StreamAgentTurn;
}): CommunicationRunner {
  return async ({
    tenantId,
    agentId,
    conversationId,
    requestId,
    text,
    attachment,
    originalAudio,
    signal,
    source,
    sender,
    onText,
    model,
  }) => {
    signal?.throwIfAborted();
    const content = attachment
      ? text
        ? [{ type: 'text' as const, text }, attachment]
        : [attachment]
      : text;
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
        saved.input !== JSON.stringify([content]) ||
        (conversationId && saved.conversationId !== conversationId)
      )
        throw new Error('Conflicting communication request.');
      if (saved.text) await onText?.(saved.text);
      return { text: saved.text ?? '', conversationId: saved.conversationId, runId: saved.runId };
    }
    if (source === 'channel' && sender && conversationId && !model) {
      // Resume with the exact options admitted for this request, even after a preference change.
      const [row] = await database.db
        .select({ selection: sessions.model, admitted: runs.modelSelection })
        .from(sessions)
        .leftJoin(
          runs,
          and(
            eq(runs.sessionId, sessions.id),
            eq(runs.profileId, agentId),
            eq(runs.tenantId, tenantId),
            eq(runs.requestKey, key),
          ),
        )
        .where(
          and(
            eq(sessions.tenantId, tenantId),
            eq(sessions.profileId, agentId),
            eq(sessions.id, conversationId),
            eq(sessions.origin, 'channel'),
          ),
        )
        .limit(1);
      model = channelModelSchema.safeParse(row?.admitted ?? row?.selection).data;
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
      sender,
      originalAudio,
      browser:
        source === 'channel' && sender
          ? channelBrowser(database.db, { tenantId, agentId }, signal)
          : undefined,
      ...(model ?? (await gatewayDefaults.conversationModel(tenantId, agentId))),
      messages: [{ role: 'user', content }],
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
