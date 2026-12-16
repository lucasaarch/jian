import { createHash } from 'node:crypto';
import type { ChatContentPart } from '#gateway/core/llm/ports.js';
import type { ChatProviderKind } from '#gateway/core/providers/provider.js';

export type CommunicationSource = 'channel' | 'schedule' | 'group' | 'agent';
export type SenderIdentity = {
  contactId: string;
  personId: string | null;
  isOwner: boolean;
  group: boolean;
  channel: 'whatsapp' | 'telegram';
};
export type CommunicationAttachment = Extract<ChatContentPart, { type: 'image' | 'file' }>;
export type OriginalAudio = {
  data: string;
  mediaType: string;
  filename: string;
  transcript?: string;
  voice: boolean;
};
export type CommunicationRunner = (input: {
  tenantId: string;
  agentId: string;
  conversationId?: string;
  requestId: string;
  text: string;
  attachment?: CommunicationAttachment;
  originalAudio?: OriginalAudio;
  signal?: AbortSignal;
  source: CommunicationSource;
  sender?: SenderIdentity;
  onText?: (delta: string) => void | Promise<void>;
  model?: { provider: ChatProviderKind; modelId: string; accountId?: string };
}) => Promise<{ text: string; conversationId: string; runId: string }>;

export function communicationKey(source: CommunicationSource, requestId: string) {
  return `${source}-${createHash('sha256').update(requestId).digest('hex')}`;
}
