import type { CommunicationSource } from '../communications/runner.js';
import type { ChatSources } from '../llm/chat-sources.js';

export interface MediaTurnScope {
  tenantId: string;
  agentId: string;
  conversationId: string;
  runId: string;
  attemptId?: string;
  workerId?: string;
  source?: CommunicationSource;
  contactThread?: boolean;
  channel?: 'telegram' | 'whatsapp';
  sources?: ChatSources;
}

export interface GeneratedMedia<Mime extends string> {
  bytes: Uint8Array;
  mimeType: Mime;
}

export interface GeneratedMediaStore<Mime extends string> {
  save(scope: MediaTurnScope, media: GeneratedMedia<Mime>, analysis?: string): Promise<string>;
  read(tenantId: string, id: string): Promise<GeneratedMedia<Mime> | undefined>;
}
