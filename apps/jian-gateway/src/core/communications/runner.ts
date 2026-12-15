import { createHash } from 'node:crypto';
import type { ChatProviderKind } from '../providers/provider.js';

export type CommunicationSource = 'channel' | 'schedule' | 'group' | 'agent';
export type CommunicationRunner = (input: {
  tenantId: string;
  agentId: string;
  conversationId?: string;
  requestId: string;
  text: string;
  signal?: AbortSignal;
  source: CommunicationSource;
  onText?: (delta: string) => void | Promise<void>;
  model?: { provider: ChatProviderKind; modelId: string; accountId?: string };
}) => Promise<{ text: string; conversationId: string; runId: string }>;

export function communicationKey(source: CommunicationSource, requestId: string) {
  return `${source}-${createHash('sha256').update(requestId).digest('hex')}`;
}
