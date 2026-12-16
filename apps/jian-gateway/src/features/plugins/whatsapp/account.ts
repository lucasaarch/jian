/**
 * Connect and disconnect the personal WhatsApp plugin for a local agent.
 * The record and its passive history are separate from the agent's channels.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { config } from '#gateway/config.js';
import { db } from '#gateway/database/default.js';
import { type AgentScope, readTurnAgent } from '#gateway/features/conversations/turn-state.js';
import { connectionView } from '#gateway/features/transports/connections.js';
import { communicationConnections as channels } from '#gateway/schema.js';

function forAgent(scope: AgentScope) {
  return and(eq(channels.tenantId, scope.tenantId), eq(channels.agentId, scope.agentId));
}

export async function personalLink(scope: AgentScope) {
  const [row] = await db
    .select()
    .from(channels)
    .where(and(forAgent(scope), eq(channels.personal, true)));
  return row;
}

/** A paired account keeps its tools while reconnecting. An unscanned QR never enables them. */
export async function pairedPersonalAccount(scope: AgentScope) {
  if (config.TENANCY_MODE !== 'local' || scope.tenantId !== 'local') return;
  const row = await personalLink(scope);
  if (row?.address) return row;
}

export async function readPersonalConnection(scope: AgentScope) {
  await readTurnAgent(scope);
  const row = await personalLink(scope);
  return row ? connectionView(row) : disconnected;
}

const disconnected = { status: 'disconnected' as const, accountId: null, qr: null, error: null };

export async function linkPersonalWhatsApp(scope: AgentScope) {
  await readTurnAgent(scope);
  const [row] = await db
    .insert(channels)
    .values({ ...scope, type: 'whatsapp', personal: true })
    .onConflictDoNothing()
    .returning();
  if (row) return connectionView(row);
  const [restarting] = await db
    .update(channels)
    .set({
      desired: true,
      generation: randomUUID(),
      connection: 'connecting',
      nextConnectAt: new Date(),
      error: null,
    })
    .where(and(forAgent(scope), eq(channels.personal, true), eq(channels.desired, false)))
    .returning();
  return restarting ? connectionView(restarting) : readPersonalConnection(scope);
}

export async function disconnectPersonalWhatsApp(scope: AgentScope) {
  await readTurnAgent(scope);
  await db.delete(channels).where(and(forAgent(scope), eq(channels.personal, true)));
  return disconnected;
}
