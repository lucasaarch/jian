/**
 * Keep process-local live sockets discoverable to their HTTP handlers and
 * conversation tools. Durable call history remains in PostgreSQL; this registry
 * only owns the active socket controls on the replica holding the call.
 */
import type { LiveMessageContent } from './transcript.js';

export type LiveSession = {
  tenantId: string;
  agentId: string;
  conversationId: string;
  signal: AbortSignal;
  audio(data: string): void;
  message(
    id: string,
    content: LiveMessageContent,
  ): Promise<{ conversationId: string; delegated: boolean }>;
  finish(): Promise<{ conversationId: string }>;
};

const active = new Map<string, LiveSession>();

export function activeLiveSessions() {
  return active.values();
}

export function findLiveSession(tenantId: string, callId: string) {
  const session = active.get(callId);
  return session?.tenantId === tenantId ? session : undefined;
}

export function hasLiveSessionForConversation(
  tenantId: string,
  agentId: string,
  conversationId: string,
) {
  return findLiveSessionForConversation(tenantId, agentId, conversationId) !== undefined;
}

export function findLiveSessionForConversation(
  tenantId: string,
  agentId: string,
  conversationId: string,
) {
  return [...active.values()].find(
    (session) =>
      session.tenantId === tenantId &&
      session.agentId === agentId &&
      session.conversationId === conversationId &&
      !session.signal.aborted,
  );
}

export function registerLiveSession(callId: string, session: LiveSession) {
  active.set(callId, session);
}

export function removeLiveSession(callId: string) {
  active.delete(callId);
}
